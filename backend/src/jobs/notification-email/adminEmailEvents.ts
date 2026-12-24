import type { JobResult, JobWithMetadata } from 'pg-boss';
import type { EntityManager } from 'typeorm';
import { FRONTEND_ROUTES } from '../../constants/frontendRoutes';
import DatasetEntity from '../../entities/Dataset';
import { outputMessage, queueReapCode, translateJobError, UNEXPECTED_JOB_ERROR_CODE } from '../../errors/jobErrorMessages';
import type { AdminEmailEventJob, BulkLoadJob, NotificationEmailJob, RasterLoadJob } from '../../interfaces/Job';
import { EntityType } from '../../types/data';
import type { AdminEmailEvent } from '../../types/EmailSettings';
import { EmailEvent } from '../../types/enums';
import type { UserRequestKind } from '../../types/UserRequests';
import { getAppAddress } from '../../utils/app-url';
import { getEntityManager } from '../../utils/data-source';
import { canSendEmail } from '../../utils/email';
import { getErrorMessage } from '../../utils/error';
import { log } from '../../utils/logger';
import { PG_BOSS_SCHEMA } from '../../utils/pgBossSchema';
import { getEntity } from '../../utils/slugs';
import { REQUEST_KIND_NAMES, type EmailValues } from './emailEvents';
import { adminAddressesFor, readEmailSettings } from './emailSettings';
import { enqueueNotificationEmail, sendToEmailQueue } from './NotificationEmailJob';

export type LoadJob = BulkLoadJob | RasterLoadJob;

/** A load that failed for good, with what runJob recorded of the error it threw. */
export type FailedLoadJob = LoadJob & { errors?: { code: string; params?: Record<string, unknown> }[] };

const REQUEST_ROUTES: Record<UserRequestKind, string> = {
  access: FRONTEND_ROUTES.ADMIN_ACCESS_REQUESTS,
  more_data: FRONTEND_ROUTES.ADMIN_MORE_DATA_REQUESTS,
  // No page of their own yet
  wrong_data: FRONTEND_ROUTES.ADMIN_USER_REQUESTS,
  suggestion: FRONTEND_ROUTES.ADMIN_USER_REQUESTS,
};

/**
 * Queues an Email Event for the Admin Recipients in `entityManager`'s transaction. Give a `jobId` when the caller is a
 * job that may run twice: only the first event under one id is queued.
 */
const enqueueAdminEvent = async <Event extends AdminEmailEvent>(
  entityManager: EntityManager,
  event: Event,
  valuesFor: (baseUrl: string) => EmailValues[Event],
  jobId?: string,
): Promise<void> => {
  const app = getAppAddress();
  // Without it no link can be built, and the deployment can't send email either (canSendEmail)
  if (app) {
    await sendToEmailQueue(entityManager, { event, values: valuesFor(app.baseUrl) } as AdminEmailEventJob, jobId);
  }
};

const findDataset = (entityManager: EntityManager, slug: string): Promise<DatasetEntity> =>
  getEntity({ entityManager, entitlements: {} }, DatasetEntity, EntityType.DATASET, slug);

const datasetValues = ({ name, slug }: DatasetEntity, baseUrl: string): EmailValues[EmailEvent.LOAD_FINISHED] => ({
  dataset_name: name,
  dataset_link: `${baseUrl}${FRONTEND_ROUTES.ADMIN_DATASET}/${encodeURIComponent(slug)}`,
});

/**
 * Whether the load is done once this Attempt ends, and had a File to load. It isn't done when the job was cancelled, or
 * waits for its next Attempt. Which Attempt runs doesn't matter: pg-boss completes a job by its id alone, so an Attempt
 * that lost its job while still alive also completes the one that runs now (docs/adr/0079), and nothing is queued after
 * that. The File may have been loaded by an earlier Attempt, so it is the job that says so (markLoadsFiles).
 */
const completesLoad = async (entityManager: EntityManager, { id, name }: JobWithMetadata<LoadJob>): Promise<boolean> => {
  const rows: unknown[] = await entityManager.query(
    `SELECT 1 FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1 AND id = $2 AND state = 'active' AND data @> '{"loads_files": true}'`,
    [name, id],
  );
  return rows.length > 0;
};

/**
 * For a Bulk Load or Raster Load that ended well. One that had nothing to load, such as a Raster Load that only removes
 * layers, sends nothing. Never throws: the load is done, whatever happens to its email.
 */
export const enqueueLoadFinished = async (job: JobWithMetadata<LoadJob>): Promise<void> => {
  try {
    const entityManager = await getEntityManager();
    if (await completesLoad(entityManager, job)) {
      const dataset = await findDataset(entityManager, job.data.dataset_id);
      await enqueueAdminEvent(entityManager, EmailEvent.LOAD_FINISHED, baseUrl => datasetValues(dataset, baseUrl), job.id);
    }
  } catch (error) {
    log.error('Email Event not queued', { event: EmailEvent.LOAD_FINISHED, job_id: job.id, error: getErrorMessage(error) });
  }
};

/** One Attempt at a job of an Email Event. Unlike runAttempt, any failure is left to a retry, on the queue's schedule. */
const attemptEvent = async (job: JobWithMetadata<unknown>, event: AdminEmailEvent, handle: () => Promise<void>): Promise<JobResult> => {
  try {
    await handle();
    return { id: job.id, status: 'completed' };
  } catch (error) {
    const message = getErrorMessage(error);
    log.error('Email Event not handled', { event, job_id: job.id, attempt: job.retryCount + 1, error: message });
    return { id: job.id, status: 'failed', output: { message } };
  }
};

/** For a Bulk Load or Raster Load that failed for good. pg-boss copied it to this queue as it failed it (setupQueues). */
export const attemptFailedLoad = async (job: JobWithMetadata<FailedLoadJob>): Promise<JobResult> => {
  const result = await attemptEvent(job, EmailEvent.LOAD_FAILED, async () => {
    const { id, sourceId, data, output } = job;
    const entityManager = await getEntityManager();
    const dataset = await findDataset(entityManager, data.dataset_id);
    // With no error recorded, pg-boss ended the load itself, and the output says why
    const error = data.errors?.[0] ?? { code: queueReapCode(outputMessage(output) ?? '') ?? UNEXPECTED_JOB_ERROR_CODE };
    const reason = translateJobError(error.code, error.params).message;
    const valuesFor = (baseUrl: string) => ({ ...datasetValues(dataset, baseUrl), reason });
    // Under the load's own id, as Load finished is: pg-boss can still fail a load that has just queued that one, when it
    // can't record the load as completed
    await enqueueAdminEvent(entityManager, EmailEvent.LOAD_FAILED, valuesFor, sourceId ?? id);
  });
  // pg-boss puts a failure's output in place of the job's, which is what says why the load ended: the retry needs it
  return result.status === 'failed' ? { ...result, output: job.output } : result;
};

/** Call it in the transaction that creates the request. It takes neither the requester nor their text (see EmailValues). */
export const enqueueUserRequestArrived = (entityManager: EntityManager, kind: UserRequestKind, datasetNames: string[]): Promise<void> =>
  enqueueAdminEvent(entityManager, EmailEvent.USER_REQUEST_ARRIVED, baseUrl => ({
    request_kind: REQUEST_KIND_NAMES[kind],
    dataset_names: datasetNames.join(', ') || 'none',
    request_link: `${baseUrl}${REQUEST_ROUTES[kind]}`,
  }));

/**
 * Tells the Admin Recipients about an Email Event: queues a Notification Email for each that chose it, or for none of
 * them if one can't be queued. Each has a job of its own, so a bad address holds up nobody else.
 */
export const attemptAdminEmailEvent = (job: JobWithMetadata<AdminEmailEventJob>): Promise<JobResult> =>
  attemptEvent(job, job.data.event, async () => {
    const { event, values } = job.data;
    const entityManager = await getEntityManager();
    const addresses = canSendEmail() ? adminAddressesFor(await readEmailSettings(entityManager), event) : [];
    await entityManager.transaction(async manager => {
      for (const to of addresses) {
        await enqueueNotificationEmail(manager, { event, to, values } as NotificationEmailJob);
      }
    });
    log.info('Email Event handled', { event, job_id: job.id, emails: addresses.length });
  });
