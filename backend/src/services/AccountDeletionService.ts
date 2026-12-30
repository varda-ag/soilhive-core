import { StatusCodes } from 'http-status-codes';
import { QueryFailedError } from 'typeorm';
import {
  anonymizeEditors,
  deleteDataRequests,
  deleteFilters,
  deleteIdentity,
  deleteInvites,
  deleteJobs,
  deleteSavedSearches,
  deleteUserRequests,
  disownFilters,
  findFiltersInUse,
  findGrantedPluginConfigs,
  findNamedInPluginConfigs,
  findPerson,
  findPersonJobs,
  findUnattachedRuns,
  lockFilters,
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

// Postgres: query_canceled, raised when a statement outlasts the statement_timeout that checkTime sets
const STATEMENT_TIMEOUT_CODE = '57014';

const incomplete = (): ErrorResponse =>
  new ErrorResponse('Your data could not be deleted this time. Try again.', StatusCodes.SERVICE_UNAVAILABLE, {
    account_deletion_incomplete: true,
  });

/** Throws once the time is up. Called between steps and batches. */
type CheckTime = () => Promise<void>;

/** Deletes what the platform holds about a person, on their own request (docs/adr/0097). */
export default class AccountDeletionService {
  private jobService = new JobService();
  private configService = new ConfigService();
  private dataRequestService = new DataRequestService();
  private soilIndexRunService = new SoilIndexRunService();

  /**
   * `DELETE /me`, in the request's transaction. When it runs out of time, everything rolls back but
   * the jobs it cancelled and the Bundles and Soil Index scores it deleted. A retry does the rest.
   * Logs counts only, never who it was.
   */
  deleteMe = async (requestData: RequestData): Promise<void> => {
    this.assertMayDelete(requestData);

    const timeoutMs = getAccountDeletionTimeoutMs();
    const deadline = Date.now() + timeoutMs;
    const checkTime: CheckTime = async () => {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw incomplete();
      }
      await requestData.entityManager.query(`SET LOCAL statement_timeout = ${left}`);
    };

    // For storage, and pg-boss on its own connections, which the statement timeout doesn't cover
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(incomplete()), timeoutMs);
    });
    try {
      const counts = await Promise.race([this.deleteEverything(requestData, checkTime), timedOut]);
      log.info('Account deleted', counts);
    } catch (error) {
      const isTimeout = error instanceof QueryFailedError && (error.driverError as { code?: string })?.code === STATEMENT_TIMEOUT_CODE;
      const failure = isTimeout ? incomplete() : error;
      log.warn('Account not deleted', { status: failure instanceof ErrorResponse ? failure.status : undefined, timeout_ms: timeoutMs });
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
  private deleteEverything = async (requestData: RequestData, checkTime: CheckTime): Promise<Record<string, number>> => {
    const manager = requestData.entityManager;
    await checkTime();
    const person = await findPerson(manager, getSubject(requestData), requireSub(requestData));

    await this.cancelJobs((await findPersonJobs(manager, person)).filter(job => job.unfinished));
    // Read again: an Export may have recorded its Bundle just before it was cancelled
    const jobs = await findPersonJobs(manager, person);
    const bundles = await this.deleteBundles(jobs, checkTime);

    // Before the grants are deleted, as they say who else holds an item, and before this transaction locks any job
    const configs = await this.deleteConfigs(requestData, person, checkTime);

    // Before the grants and the Filters: an Invite can still give a grant, and the other two name Filters
    await checkTime();
    const invites = await deleteInvites(manager, person);
    const userRequests = await deleteUserRequests(manager, person);
    const savedSearches = await deleteSavedSearches(manager, person);

    await checkTime();
    const filterIds = await lockFilters(manager, person);
    const runs = await findUnattachedRuns(
      manager,
      jobs.filter(({ queue }) => queue === JobQueues.DATA_REQUESTS || queue === JobQueues.SOIL_INDEXES).map(({ id }) => id),
    );
    const named = new Set(await findNamedInPluginConfigs(manager, [...filterIds, ...runs.dataRequests, ...runs.soilIndexRuns]));
    const isUnnamed = (id: string) => !named.has(id);

    const dataRequests = await deleteDataRequests(manager, runs.dataRequests.filter(isUnnamed));
    const soilIndexRuns = runs.soilIndexRuns.filter(isUnnamed);
    for (const run of soilIndexRuns) {
      await checkTime();
      await destroySoilIndexRun(manager, run);
      forgetSoilIndexTiling(run);
    }

    await checkTime();
    const inUse = new Set([...(await findFiltersInUse(manager, filterIds)), ...named]);
    const filtersKept = await disownFilters(
      manager,
      filterIds.filter(id => inUse.has(id)),
    );
    const filters = await deleteFilters(
      manager,
      filterIds.filter(id => !inUse.has(id)),
    );

    await checkTime();
    const anonymized = await anonymizeEditors(manager, person);
    await deleteIdentity(manager, person);
    await checkTime();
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
      filters,
      filters_kept: filtersKept,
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
  private deleteBundles = async (jobs: PersonJob[], checkTime: CheckTime): Promise<number> => {
    const paths = jobs.flatMap(({ queue, download_path }) =>
      queue === JobQueues.EXPORT && download_path && isDownloadPath(download_path) ? [download_path] : [],
    );
    if (paths.length === 0) {
      return 0;
    }
    const storage = FileService.getStorageEngine();
    for (let start = 0; start < paths.length; start += BUNDLE_DELETE_CONCURRENCY) {
      await checkTime();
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
  private deleteConfigs = async (requestData: RequestData, person: string[], checkTime: CheckTime): Promise<number> => {
    let deleted = 0;
    for (const id of await findGrantedPluginConfigs(requestData.entityManager, person)) {
      await checkTime();
      if (await this.configService.deleteUnlessShared(requestData, id, person)) {
        await this.dataRequestService.deleteAttachedDataRequests(requestData, id);
        await this.soilIndexRunService.deleteAttachedSoilIndexRuns(requestData, id);
        deleted++;
      }
    }
    return deleted;
  };
}
