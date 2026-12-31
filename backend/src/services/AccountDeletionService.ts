import { StatusCodes } from 'http-status-codes';
import { QueryFailedError } from 'typeorm';
import {
  anonymizeEditors,
  anonymizeFilters,
  deleteDataRequests,
  deleteIdentity,
  deleteInvites,
  deleteJobs,
  deleteSavedSearches,
  deleteUserRequests,
  findGrantedPluginConfigs,
  findNamedInPluginConfigs,
  findPerson,
  findPersonJobs,
  findUnattachedRuns,
  PersonJob,
} from '../data-layer/AccountDeletion';
import { destroySoilIndexRun } from '../data-layer/SoilIndexRuns';
import { forgetSoilIndexTiling } from '../data-layer/SoilIndexTiles';
import { RequestData } from '../interfaces/RequestData';
import { isDownloadPath } from '../jobs/soil-export/storageHelpers';
import { AuthModes, JobQueues } from '../types/enums';
import { getSubject, isMachineCaller, requireSub } from '../utils/auth';
import { ErrorResponse, getErrorMessage } from '../utils/error';
import { log } from '../utils/logger';
import { getAccountDeletionTimeoutMs } from '../utils/utils';
import ConfigService from './ConfigService';
import DataRequestService from './DataRequestService';
import FileService from './FileService';
import JobService from './JobService';
import SoilIndexRunService from './SoilIndexRunService';

/** How old the access token may be, in seconds. The app must send the person to sign in again first (docs/adr/0097). */
const MAX_TOKEN_AGE_S = 300;

const BUNDLE_DELETE_CONCURRENCY = 10;

// Postgres: query_canceled, raised when a statement outlasts the statement_timeout that startStep sets
const STATEMENT_TIMEOUT_CODE = '57014';

const incomplete = (): ErrorResponse =>
  new ErrorResponse('Your data could not be deleted this time. Try again.', StatusCodes.SERVICE_UNAVAILABLE, {
    account_deletion_incomplete: true,
  });

/** Called at each step and batch, with the step's name for the logs. Throws once the time is up. */
type StartStep = (name: string) => Promise<void>;

/** How long each step took. Starting one ends the one before, and one started again adds to its time. */
class StepTimes {
  running?: string;
  private startedAt = 0;
  private ended: Record<string, number> = {};

  start(name: string): void {
    this.ended = this.read();
    this.running = name;
    this.startedAt = Date.now();
  }

  /** As `<step>_ms`, with the running step's time so far: the time can run out in the middle of it. */
  read(): Record<string, number> {
    if (!this.running) {
      return {};
    }
    const key = `${this.running}_ms`;
    return { ...this.ended, [key]: (this.ended[key] ?? 0) + Date.now() - this.startedAt };
  }
}

/** Deletes what the platform holds about a person, on their own request (docs/adr/0097). */
export default class AccountDeletionService {
  private jobService = new JobService();
  private configService = new ConfigService();
  private dataRequestService = new DataRequestService();
  private soilIndexRunService = new SoilIndexRunService();

  /**
   * `DELETE /me`, in the request's transaction. When it runs out of time, everything rolls back but
   * the jobs it cancelled and the Bundles and Soil Index scores it deleted. A retry does the rest.
   * Logs counts and step times only, never who it was.
   */
  deleteMe = async (requestData: RequestData): Promise<void> => {
    this.assertMayDelete(requestData);

    const timeoutMs = getAccountDeletionTimeoutMs();
    const deadline = Date.now() + timeoutMs;
    const times = new StepTimes();
    const startStep: StartStep = async name => {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw incomplete();
      }
      await requestData.entityManager.query(`SET LOCAL statement_timeout = ${left}`);
      times.start(name);
    };

    // For storage, and pg-boss on its own connections, which the statement timeout doesn't cover
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(incomplete()), timeoutMs);
    });
    try {
      const counts = await Promise.race([this.deleteEverything(requestData, startStep), timedOut]);
      log.info('Account deleted', { ...counts, ...times.read() });
    } catch (error) {
      const isTimeout = error instanceof QueryFailedError && (error.driverError as { code?: string })?.code === STATEMENT_TIMEOUT_CODE;
      const failure = isTimeout ? incomplete() : error;
      log.warn('Account not deleted', {
        status: failure instanceof ErrorResponse ? failure.status : undefined,
        timeout_ms: timeoutMs,
        stopped_at: times.running,
        ...times.read(),
      });
      throw failure;
    } finally {
      clearTimeout(timer);
    }
  };

  private assertMayDelete = (requestData: RequestData): void => {
    if (ConfigService.getAuthConfig().authMode !== AuthModes.OIDC) {
      throw new ErrorResponse('This deployment keeps no personal data to delete', StatusCodes.NOT_FOUND);
    }
    requireSub(requestData);
    const token = requestData.token!;
    if (isMachineCaller(token) || token.isInternalRequest) {
      throw new ErrorResponse('Only a person signed in with the identity provider can delete their data', StatusCodes.FORBIDDEN);
    }
    if (token.isSuperAdmin) {
      throw new ErrorResponse('A super-admin cannot delete their own data', StatusCodes.FORBIDDEN, {
        super_admin_cannot_self_delete: true,
      });
    }
    if (typeof token.iat !== 'number') {
      throw new ErrorResponse('The access token does not say when it was issued', StatusCodes.FORBIDDEN, { auth_time_missing: true });
    }
    if (Date.now() / 1000 - token.iat > MAX_TOKEN_AGE_S) {
      throw new ErrorResponse('Sign in again to delete your data', StatusCodes.FORBIDDEN, { recent_login_required: true });
    }
  };

  /** Each step runs before the ones that rely on it (docs/adr/0097). */
  private deleteEverything = async (requestData: RequestData, startStep: StartStep): Promise<Record<string, number>> => {
    const manager = requestData.entityManager;
    await startStep('find_person');
    const person = await findPerson(manager, getSubject(requestData), requireSub(requestData));

    await startStep('find_jobs');
    const unfinished = (await findPersonJobs(manager, person)).filter(job => job.unfinished);
    await startStep('cancel_jobs');
    await this.cancelJobs(unfinished);
    // Read again: an Export may have recorded its Bundle just before it was cancelled
    await startStep('find_jobs');
    const jobs = await findPersonJobs(manager, person);
    const bundles = await this.deleteBundles(jobs, startStep);

    // Before the grants are deleted, as they say who else holds an item, and before this transaction locks any job
    const configs = await this.deleteConfigs(requestData, person, startStep);

    // Before the grants: an Invite can still give one
    await startStep('invites');
    const invites = await deleteInvites(manager, person);
    await startStep('user_requests');
    const userRequests = await deleteUserRequests(manager, person);
    await startStep('saved_searches');
    const savedSearches = await deleteSavedSearches(manager, person);
    await startStep('filters');
    const filters = await anonymizeFilters(manager, person);

    await startStep('find_runs');
    const runs = await findUnattachedRuns(
      manager,
      jobs.filter(({ queue }) => queue === JobQueues.DATA_REQUESTS || queue === JobQueues.SOIL_INDEXES).map(({ id }) => id),
    );
    const named = new Set(await findNamedInPluginConfigs(manager, [...runs.dataRequests, ...runs.soilIndexRuns]));
    const isUnnamed = (id: string) => !named.has(id);

    await startStep('data_requests');
    const dataRequests = await deleteDataRequests(manager, runs.dataRequests.filter(isUnnamed));
    const soilIndexRuns = runs.soilIndexRuns.filter(isUnnamed);
    for (const run of soilIndexRuns) {
      await startStep('soil_index_runs');
      await destroySoilIndexRun(manager, run);
      forgetSoilIndexTiling(run);
    }

    await startStep('editors');
    const anonymized = await anonymizeEditors(manager, person);
    await startStep('identity');
    await deleteIdentity(manager, person);
    await startStep('jobs');
    const jobsDeleted = await deleteJobs(manager, person);

    return {
      bundles,
      configs,
      invites: invites.deleted,
      invites_withdrawn: invites.withdrawn,
      user_requests: userRequests,
      saved_searches: savedSearches,
      data_requests: dataRequests,
      soil_index_runs: soilIndexRuns.length,
      filters_anonymized: filters,
      anonymized,
      jobs: jobsDeleted,
    };
  };

  private cancelJobs = async (jobs: PersonJob[]): Promise<void> => {
    for (const queue of new Set(jobs.map(job => job.queue))) {
      await this.jobService.cancelJobInQueue(
        queue,
        jobs.filter(job => job.queue === queue).map(job => job.id),
      );
    }
  };

  /**
   * Runs before the commit, because the jobs deleted in this transaction are the only record of where
   * the Bundles are. One that can't be deleted stops everything; one already gone counts as deleted.
   */
  private deleteBundles = async (jobs: PersonJob[], startStep: StartStep): Promise<number> => {
    const paths = jobs.flatMap(({ queue, download_path }) =>
      queue === JobQueues.EXPORT && download_path && isDownloadPath(download_path) ? [download_path] : [],
    );
    if (paths.length === 0) {
      return 0;
    }
    const storage = FileService.getStorageEngine();
    for (let start = 0; start < paths.length; start += BUNDLE_DELETE_CONCURRENCY) {
      await startStep('bundles');
      try {
        await Promise.all(paths.slice(start, start + BUNDLE_DELETE_CONCURRENCY).map(path => storage.deleteFile(path)));
      } catch (error) {
        log.error('Failed to delete an Export Bundle for an account deletion', { error: getErrorMessage(error) });
        throw incomplete();
      }
    }
    return paths.length;
  };

  /** Deletes the plugin config items nobody else can read, and what is attached to them, as controllers/configs does. */
  private deleteConfigs = async (requestData: RequestData, person: string[], startStep: StartStep): Promise<number> => {
    let deleted = 0;
    await startStep('configs');
    for (const id of await findGrantedPluginConfigs(requestData.entityManager, person)) {
      await startStep('configs');
      if (await this.configService.deleteUnlessShared(requestData, id, person)) {
        await startStep('config_data_requests');
        await this.dataRequestService.deleteAttachedDataRequests(requestData, id);
        await startStep('config_soil_index_runs');
        await this.soilIndexRunService.deleteAttachedSoilIndexRuns(requestData, id);
        deleted++;
      }
    }
    return deleted;
  };
}
