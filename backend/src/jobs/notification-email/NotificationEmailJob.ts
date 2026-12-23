import { EntityManager } from 'typeorm';
import { JobResult, JobWithMetadata } from 'pg-boss';
import { NotificationEmailJob } from '../../interfaces/Job';
import { getPgBoss } from '../../services/PgBoss';
import { JobQueues } from '../../types/enums';
import { getEntityManager } from '../../utils/data-source';
import { canSendEmail, isPermanentRejection, sendEmail } from '../../utils/email';
import { getErrorMessage } from '../../utils/error';
import { log } from '../../utils/logger';
import { maskEmail, maskEmailsIn } from '../../utils/mask-email';
import { getEmailBranding, renderEmail } from './emailLayout';
import { currentTemplate, readEmailSettings } from './emailSettings';
import { fillTemplate } from './emailTemplates';

/**
 * Queues a Notification Email in `entityManager`'s transaction, so it goes out only if the action it is about
 * commits, and always when it does. JobService.createJob can't do that: pg-boss inserts its jobs on a connection
 * of its own. With a manager that has no transaction open, the job is queued at once. Returns the job's id.
 */
export const enqueueNotificationEmail = async (entityManager: EntityManager, email: NotificationEmailJob): Promise<string> => {
  const db = { executeSql: async (sql: string, values?: unknown[]) => ({ rows: await entityManager.query(sql, values) }) };
  const id = await getPgBoss().send(JobQueues.NOTIFICATION_EMAIL, email, { db });
  if (!id) {
    throw new Error('Failed to queue the Notification Email');
  }
  return id;
};

/**
 * One Attempt to send a Notification Email. Unlike runAttempt, a failure is retried (`failed`), on the queue's
 * schedule in PgBoss.ts, unless the mail server refused the email for good (`deadletter`). These logs are the
 * only record of an email. They never hold a full address, nor does the job's output.
 *
 * Delivery is at least once: if this process dies after the mail server took the email but before pg-boss
 * recorded it, the next Attempt sends it again.
 */
export const attemptNotificationEmail = async (job: JobWithMetadata<NotificationEmailJob>): Promise<JobResult> => {
  const { event, to, values } = job.data;
  const attributes = { event, job_id: job.id, to: maskEmail(to) };
  const fail = (error: string, isFinal: boolean): JobResult => {
    if (isFinal) {
      log.error('Notification Email failed', { ...attributes, error });
    } else {
      log.warn('Notification Email not sent, to be retried', { ...attributes, attempt: job.retryCount + 1, error });
    }
    return { id: job.id, status: isFinal ? 'deadletter' : 'failed', output: { message: error } };
  };

  if (!canSendEmail()) {
    return fail('This deployment is not set up to send email', true);
  }
  try {
    // Written now rather than when queued, so the email has the Email Template, logo and colours of today
    const entityManager = await getEntityManager();
    const content = fillTemplate(currentTemplate(await readEmailSettings(entityManager), event), values);
    const branding = await getEmailBranding(entityManager);
    await sendEmail({ to, subject: content.subject, ...renderEmail({ event, ...content }, branding) });
  } catch (error) {
    return fail(maskEmailsIn(getErrorMessage(error), to), isPermanentRejection(error) || job.retryCount >= job.retryLimit);
  }
  log.info('Notification Email sent', attributes);
  return { id: job.id, status: 'completed' };
};
