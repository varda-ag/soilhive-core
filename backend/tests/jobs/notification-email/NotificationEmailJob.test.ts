import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { JobWithMetadata } from 'pg-boss';
import { EMAIL_SETTINGS_CONFIG_ID } from '../../../src/constants/constants';
import { JsonStorage } from '../../../src/entities/JsonStorage';
import { NotificationEmailJob } from '../../../src/interfaces/Job';
import { attemptNotificationEmail, enqueueNotificationEmail } from '../../../src/jobs/notification-email/NotificationEmailJob';
import { getPgBoss, initPgBoss, PG_BOSS_SCHEMA, stopPgBoss } from '../../../src/services/PgBoss';
import type { EmailSettings } from '../../../src/types/EmailSettings';
import { EmailEvent, JobQueues } from '../../../src/types/enums';
import { getDataSource, getEntityManager } from '../../../src/utils/data-source';
import { log } from '../../../src/utils/logger';
import { sleep } from '../../../src/utils/utils';
import { SmtpServer, startSmtpServer, useSmtpServer } from '../../smtp-server';

const email: NotificationEmailJob = {
  event: EmailEvent.LOAD_FAILED,
  to: 'jane.doe@example.com',
  values: { dataset_name: 'Kenya', dataset_link: 'https://staging.example.org/admin/datasets/kenya', reason: 'The file has <no> rows' },
};

const INVITE_ID = '01a2a7cf-0000-7000-8000-000000000001';

const userEmails: NotificationEmailJob[] = [
  {
    event: EmailEvent.ACCESS_REQUEST_DECIDED,
    to: 'jane.doe@example.com',
    values: { decisions: 'Kenya: approved', request_link: 'https://staging.example.org/profile/data-requests' },
  },
  {
    event: EmailEvent.USER_REQUEST_CLOSED,
    to: 'jane.doe@example.com',
    values: { request_kind: 'More data', admin_message: 'Done', request_link: 'https://staging.example.org/profile/data-requests' },
  },
  {
    event: EmailEvent.INVITE_SENT,
    to: 'jane.doe@example.com',
    values: { invite_link: 'https://staging.example.org/invite#token', expires_on: '31 January 2027' },
    invite_id: INVITE_ID,
  },
];

const turnOffEmails = async (subject: string) =>
  (await getDataSource()).query(`INSERT INTO preferences (subject, data) VALUES ($1, '{"notification_emails": false}')`, [subject]);

let server: SmtpServer;

const saveSettings = async (settings: Partial<EmailSettings> = {}) =>
  (await getEntityManager()).getRepository(JsonStorage).save({
    id: EMAIL_SETTINGS_CONFIG_ID,
    data: {
      enabled: true,
      admin_recipients: [{ email: email.to, events: [EmailEvent.LOAD_FAILED] }],
      user_events: { [EmailEvent.ACCESS_REQUEST_DECIDED]: true, [EmailEvent.USER_REQUEST_CLOSED]: true, [EmailEvent.INVITE_SENT]: true },
      templates: {},
      ...settings,
    },
  });

const saveTemplates = (templates: EmailSettings['templates']) => saveSettings({ templates });

beforeEach(async () => {
  server = await startSmtpServer();
  useSmtpServer(server);
  await saveSettings();
  await (
    await getDataSource()
  ).query(
    `INSERT INTO invites (id, token_hash, grants, recipient, expires_at, created_by, created_by_privileged)
     VALUES ($1, 'hash', '{}', 'jane.doe@example.com', now() + interval '7 days', 'admin@example.com', true)`,
    [INVITE_ID],
  );
});

afterEach(async () => {
  jest.restoreAllMocks();
  await server.close();
});

describe('attemptNotificationEmail', () => {
  const RETRY_LIMIT = 29;
  const attempt = (retryCount = 0, data = email) =>
    attemptNotificationEmail({ id: 'job-1', data, retryCount, retryLimit: RETRY_LIMIT } as JobWithMetadata<NotificationEmailJob>);
  const attributes = { event: 'load-failed', job_id: 'job-1', to: 'j•••@example.com' };

  const spies = () => ({
    info: jest.spyOn(log, 'info').mockImplementation(() => {}),
    warn: jest.spyOn(log, 'warn').mockImplementation(() => {}),
    error: jest.spyOn(log, 'error').mockImplementation(() => {}),
  });

  it("sends the event's Email Template, filled in, in the Email Layout, and logs it", async () => {
    const { info } = spies();

    expect(await attempt()).toEqual({ id: 'job-1', status: 'completed' });

    expect(server.emails).toHaveLength(1);
    expect(server.emails[0]).toMatchObject({ to: ['jane.doe@example.com'] });
    expect(server.emails[0]!.content).toContain('Subject: Load failed: Kenya');
    // Sent in lines of at most 76 characters, each cut marked by a =
    expect(server.emails[0]!.content.replaceAll('=\r\n', '')).toContain('The file has &lt;no&gt; rows');
    expect(server.emails[0]!.content).toContain('an Admin Recipient for Load failed');
    expect(info).toHaveBeenCalledWith('Notification Email sent', attributes);
  });

  it('sends the Email Template saved in the settings, with the values escaped', async () => {
    await saveTemplates({ [EmailEvent.LOAD_FAILED]: { subject: 'Saved: {{dataset_name}}', body: '<p>Why: {{reason}}</p>' } });

    expect((await attempt()).status).toBe('completed');

    expect(server.emails[0]!.content).toContain('Subject: Saved: Kenya');
    expect(server.emails[0]!.content.replaceAll('=\r\n', '')).toContain('Why: The file has &lt;no&gt; rows');
  });

  it('sends the default for an event with no saved template, while another event has one', async () => {
    await saveTemplates({ [EmailEvent.LOAD_FINISHED]: { subject: 'Finished: {{dataset_name}}', body: '<p>Done</p>' } });

    expect((await attempt()).status).toBe('completed');

    expect(server.emails[0]!.content).toContain('Subject: Load failed: Kenya');
  });

  it.each<[string, Partial<EmailSettings>]>([
    ['the main switch was turned off', { enabled: false }],
    ['the Admin Recipient was taken off the list', { admin_recipients: [] }],
    [
      'the Admin Recipient no longer gets the event',
      { admin_recipients: [{ email: 'jane.doe@example.com', events: [EmailEvent.LOAD_FINISHED] }] },
    ],
  ])('sends nothing to an email still waiting when %s', async (_label, settings) => {
    const { info, error } = spies();
    await saveSettings(settings);

    expect(await attempt(3)).toEqual({ id: 'job-1', status: 'completed' });

    expect(server.connections).toBe(0);
    expect(info).toHaveBeenCalledWith('Notification Email not sent, as it was turned off', attributes);
    expect(error).not.toHaveBeenCalled();
  });

  it('does not look for a person in the list of Admin Recipients, but asks the main switch', async () => {
    const invite: NotificationEmailJob = {
      event: EmailEvent.INVITE_SENT,
      to: 'someone@example.com',
      values: { invite_link: 'https://staging.example.org/invite#abc', expires_on: '31 January 2027' },
      invite_id: INVITE_ID,
    };

    await attempt(0, invite);
    expect(server.emails).toHaveLength(1);

    await saveSettings({ enabled: false });
    await attempt(0, invite);
    expect(server.emails).toHaveLength(1);
  });

  it.each(userEmails)('sends no $event email still waiting once admins turned that event off, and logs it', async data => {
    const { info, error } = spies();
    const others = Object.fromEntries(userEmails.map(({ event }) => [event, event !== data.event]));
    await saveSettings({ user_events: others });

    expect(await attempt(3, data)).toEqual({ id: 'job-1', status: 'completed' });

    expect(server.connections).toBe(0);
    expect(info).toHaveBeenCalledWith('Notification Email not sent, as it was turned off', { ...attributes, event: data.event });
    expect(error).not.toHaveBeenCalled();
  });

  it.each(userEmails)('sends no $event email to a person who turned them off, and logs it', async data => {
    const { info, warn, error } = spies();
    await turnOffEmails('jane.doe@example.com');

    expect(await attempt(0, data)).toEqual({ id: 'job-1', status: 'completed' });

    expect(server.connections).toBe(0);
    expect(info).toHaveBeenCalledWith('Notification Email not sent, as the person turned these emails off', {
      ...attributes,
      event: data.event,
    });
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it.each(userEmails)('sends the $event email while only someone else turned them off', async data => {
    spies();
    await turnOffEmails('joe@example.com');

    expect((await attempt(0, data)).status).toBe('completed');

    expect(server.emails).toHaveLength(1);
    expect(server.emails[0]!.content.replaceAll('=\r\n', '')).toContain('/profile/emails');
  });

  it.each([EmailEvent.LOAD_FINISHED, EmailEvent.LOAD_FAILED, EmailEvent.USER_REQUEST_ARRIVED])(
    'still sends the %s email to an Admin Recipient who turned off their own',
    async event => {
      spies();
      await saveSettings({ admin_recipients: [{ email: email.to, events: [event] }] });
      await turnOffEmails('jane.doe@example.com');

      expect((await attempt(0, { ...email, event } as NotificationEmailJob)).status).toBe('completed');

      expect(server.emails).toHaveLength(1);
    },
  );

  it('retries, and sends nothing, while it cannot read whether the person turned them off', async () => {
    spies();
    const dataSource = await getDataSource();
    await dataSource.query('ALTER TABLE preferences RENAME TO preferences_away');
    try {
      expect((await attempt(0, userEmails[0]!)).status).toBe('failed');
      expect(server.connections).toBe(0);
    } finally {
      await dataSource.query('ALTER TABLE preferences_away RENAME TO preferences');
    }
  });

  it('leaves a temporary failure to a retry', async () => {
    const { warn, error } = spies();
    server.answers.RCPT = '450 4.2.0 <jane.doe@example.com>: Greylisted';

    const result = await attempt();

    expect(result.status).toBe('failed');
    expect(warn).toHaveBeenCalledWith('Notification Email not sent, to be retried', {
      ...attributes,
      attempt: 1,
      error: expect.stringContaining('450 4.2.0 <j•••@example.com>: Greylisted'),
    });
    expect(error).not.toHaveBeenCalled();
  });

  it('stops at once when the mail server refuses for good', async () => {
    const { warn, error } = spies();
    server.answers.RCPT = '550 5.1.1 <jane.doe@example.com>: No such user';

    const result = await attempt();

    expect(result.status).toBe('deadletter');
    expect(error).toHaveBeenCalledWith('Notification Email failed', {
      ...attributes,
      error: expect.stringContaining('550 5.1.1 <j•••@example.com>: No such user'),
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs a temporary failure as final on the last attempt', async () => {
    const { error } = spies();
    await server.close();

    expect((await attempt(RETRY_LIMIT - 1)).status).toBe('failed');
    expect(error).not.toHaveBeenCalled();
    expect((await attempt(RETRY_LIMIT)).status).toBe('deadletter');
    expect(error).toHaveBeenCalledWith('Notification Email failed', expect.objectContaining(attributes));
  });

  it('stops at once on a deployment that is not set up to send', async () => {
    const { error } = spies();
    delete process.env.APP_BASE_URL;

    expect((await attempt()).status).toBe('deadletter');
    expect(error).toHaveBeenCalledWith('Notification Email failed', {
      ...attributes,
      error: 'This deployment is not set up to send email',
    });
    expect(server.connections).toBe(0);
  });

  it.each(['450 4.2.0', '550 5.1.1'])('never writes the full address to the logs or the job on a %s', async code => {
    const { info, warn, error } = spies();
    server.answers.RCPT = `${code} <jane.doe@example.com> jane.doe@example.com refused, no user jane.doe here`;

    const result = await attempt();

    const written = JSON.stringify([result, info.mock.calls, warn.mock.calls, error.mock.calls]);
    expect(written).toContain(code);
    expect(written).not.toContain('jane.doe');
  });
});

describe('The notification-email queue', () => {
  beforeAll(async () => {
    const dataSource = await getDataSource();
    await dataSource.query(`DROP SCHEMA IF EXISTS ${PG_BOSS_SCHEMA} CASCADE;`);
    await initPgBoss();
  });

  afterAll(async () => {
    await stopPgBoss();
  });

  const findJob = async (id: string) => {
    const [job] = await getPgBoss().findJobs<NotificationEmailJob>(JobQueues.NOTIFICATION_EMAIL, { id });
    return job;
  };

  const waitForState = async (id: string, state: string) => {
    for (let i = 0; i < 100; i++) {
      const job = await findJob(id);
      if (job?.state === state) return job;
      await sleep(200);
    }
    throw new Error(`Job never ${state}, but ${(await findJob(id))?.state}`);
  };

  const runRetryNow = (id: string) =>
    getPgBoss().getDb().executeSql(`UPDATE ${PG_BOSS_SCHEMA}.job SET start_after = now() WHERE id = $1`, [id]);

  it('sends an email queued in a transaction, once that commits', async () => {
    let id = '';
    await (
      await getDataSource()
    ).transaction(async manager => {
      id = await enqueueNotificationEmail(manager, email);
      // Not there yet for anyone outside the transaction, the workers included
      expect(await findJob(id)).toBeUndefined();
    });

    await waitForState(id, 'completed');
    expect(server.emails).toHaveLength(1);
  });

  it('leaves no job behind when the transaction rolls back', async () => {
    let id = '';
    await expect(
      (await getDataSource()).transaction(async manager => {
        id = await enqueueNotificationEmail(manager, email);
        const [{ count }] = await manager.query(`SELECT count(*)::int AS count FROM ${PG_BOSS_SCHEMA}.job WHERE id = $1`, [id]);
        expect(count).toBe(1);
        throw new Error('the action failed');
      }),
    ).rejects.toThrow('the action failed');

    expect(id).not.toBe('');
    expect(await findJob(id)).toBeUndefined();
  });

  it('queues at once with a manager that has no transaction', async () => {
    const id = await enqueueNotificationEmail(await getEntityManager(), email);

    await waitForState(id, 'completed');
  });

  it('retries with a growing wait while the mail server is down, then sends once it is back', async () => {
    const { port } = server;
    await server.close();
    const id = await enqueueNotificationEmail(await getEntityManager(), email);

    const first = await waitForState(id, 'retry');
    // One to two minutes, then two to four. Read with a margin: the clocks here and in Postgres may differ
    const waitSeconds = (first.startAfter.getTime() - Date.now()) / 1000;
    expect(waitSeconds).toBeGreaterThan(45);
    expect(waitSeconds).toBeLessThan(135);
    expect(first).toMatchObject({ retryCount: 0, retryLimit: 29, retryBackoff: true, retryDelayMax: 3600 });

    server = await startSmtpServer({ CONNECT: '421 Busy' });
    process.env.SMTP_PORT = String(server.port);
    expect(server.port).not.toBe(port);
    await runRetryNow(id);
    for (let i = 0; i < 100 && (await findJob(id))?.retryCount !== 1; i++) await sleep(200);
    const second = await waitForState(id, 'retry');
    expect((second.startAfter.getTime() - Date.now()) / 1000).toBeGreaterThan(100);

    delete server.answers.CONNECT;
    await runRetryNow(id);
    await waitForState(id, 'completed');
    expect(server.emails).toHaveLength(1);
  });

  it('sends a waiting email with the template saved after it was queued', async () => {
    server.answers.CONNECT = '421 Busy';
    const id = await enqueueNotificationEmail(await getEntityManager(), email);
    expect((await waitForState(id, 'retry')).data).toEqual(email);

    await saveTemplates({ [EmailEvent.LOAD_FAILED]: { subject: 'Saved later: {{dataset_name}}', body: '<p>{{reason}}</p>' } });
    delete server.answers.CONNECT;
    await runRetryNow(id);
    await waitForState(id, 'completed');

    expect(server.emails).toHaveLength(1);
    expect(server.emails[0]!.content).toContain('Subject: Saved later: Kenya');
  });

  it('does not send a waiting email once the person has turned them off', async () => {
    server.answers.CONNECT = '421 Busy';
    const id = await enqueueNotificationEmail(await getEntityManager(), userEmails[0]!);
    await waitForState(id, 'retry');

    await turnOffEmails('jane.doe@example.com');
    delete server.answers.CONNECT;
    await runRetryNow(id);
    await waitForState(id, 'completed');

    expect(server.emails).toHaveLength(0);
  });

  it('does not retry after a 5xx answer', async () => {
    server.answers.RCPT = '550 5.1.1 No such user';
    const id = await enqueueNotificationEmail(await getEntityManager(), email);

    const job = await waitForState(id, 'failed');

    expect(job.retryCount).toBe(0);
    expect(server.connections).toBe(1);
  });

  it('deletes an email a day after it ended, as it may hold the link of an Invite', async () => {
    const id = await enqueueNotificationEmail(await getEntityManager(), userEmails[2]!);
    await waitForState(id, 'completed');
    const endedHoursAgo = (hours: number) =>
      getPgBoss()
        .getDb()
        .executeSql(`UPDATE ${PG_BOSS_SCHEMA}.job SET completed_on = now() - $2 * interval '1 hour' WHERE id = $1`, [id, hours]);
    // pg-boss looks once a day, unless told that it never did
    const cleanUp = async () => {
      await getPgBoss()
        .getDb()
        .executeSql(`UPDATE ${PG_BOSS_SCHEMA}.queue SET maintain_on = NULL WHERE name = $1`, [JobQueues.NOTIFICATION_EMAIL]);
      await getPgBoss().supervise(JobQueues.NOTIFICATION_EMAIL);
    };

    await endedHoursAgo(23);
    await cleanUp();
    expect(await findJob(id)).toBeDefined();

    await endedHoursAgo(25);
    await cleanUp();
    expect(await findJob(id)).toBeUndefined();
  });

  it('leaves the other queues at the retries docs/adr/0079 allows', async () => {
    const queues = await getPgBoss().getQueues(Object.values(JobQueues).filter(queue => queue !== JobQueues.NOTIFICATION_EMAIL));

    expect(queues).toHaveLength(Object.values(JobQueues).length - 1);
    for (const queue of queues) {
      expect(queue).toMatchObject({ retryLimit: 2, retryDelay: 60, retryBackoff: false });
    }
  });
});
