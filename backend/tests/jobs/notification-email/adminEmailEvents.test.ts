import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { JobWithMetadata } from 'pg-boss';
import request from 'supertest';
import { app } from '../../../src/app';
import { EMAIL_SETTINGS_CONFIG_ID, THEME_CONFIG_ID } from '../../../src/constants/constants';
import DatasetEntity from '../../../src/entities/Dataset';
import { JsonStorage } from '../../../src/entities/JsonStorage';
import { JobError } from '../../../src/errors/JobError';
import type { AdminEmailEventJob, BulkLoadJob, NotificationEmailJob } from '../../../src/interfaces/Job';
import * as BulkLoaderModule from '../../../src/jobs/bulk-load/BulkLoader';
import { attemptAdminEmailEvent, attemptFailedLoad, type FailedLoadJob } from '../../../src/jobs/notification-email/adminEmailEvents';
import * as NotificationEmailJobModule from '../../../src/jobs/notification-email/NotificationEmailJob';
import * as RasterLoaderModule from '../../../src/jobs/raster-load/RasterLoader';
import { getPgBoss, initPgBoss, markLoadsFiles, PG_BOSS_SCHEMA, stopPgBoss } from '../../../src/services/PgBoss';
import type { AdminRecipient, EmailSettings } from '../../../src/types/EmailSettings';
import { EmailEvent, JobQueues } from '../../../src/types/enums';
import { getDataSource, getEntityManager } from '../../../src/utils/data-source';
import { log } from '../../../src/utils/logger';
import { addDataset, addSyntheticIngestionData, addUnpublishedDataset, syntheticIngestionDataOptions } from '../../../src/utils/mock';
import { signInternalRequestToken, sleep } from '../../../src/utils/utils';
import { getDataAdminToken, getUserToken } from '../../helper';
import { SmtpServer, startSmtpServer, useSmtpServer } from '../../smtp-server';

const { LOAD_FINISHED, LOAD_FAILED, USER_REQUEST_ARRIVED } = EmailEvent;

const RECIPIENTS: AdminRecipient[] = [
  { email: 'all@example.com', events: [LOAD_FINISHED, LOAD_FAILED, USER_REQUEST_ARRIVED] },
  { email: 'loads@example.com', events: [LOAD_FINISHED, LOAD_FAILED] },
  { email: 'failures@example.com', events: [LOAD_FAILED] },
  { email: 'requests@example.com', events: [USER_REQUEST_ARRIVED] },
];

let server: SmtpServer;

const saveSettings = async (settings: Partial<EmailSettings> = {}) =>
  (await getEntityManager()).getRepository(JsonStorage).save({
    id: EMAIL_SETTINGS_CONFIG_ID,
    data: { enabled: true, admin_recipients: RECIPIENTS, user_events: {}, templates: {}, ...settings },
  });

type EmailJobRow = { id: string; state: string; data: NotificationEmailJob | AdminEmailEventJob };

const emailJobs = async (): Promise<EmailJobRow[]> =>
  (await getDataSource()).query(`SELECT id, state, data FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1 ORDER BY created_on`, [
    JobQueues.NOTIFICATION_EMAIL,
  ]);

const unfinishedJobs = async (): Promise<number> => {
  const [{ count }] = await (
    await getDataSource()
  ).query(`SELECT count(*)::int AS count FROM ${PG_BOSS_SCHEMA}.job WHERE state < 'completed' AND name = ANY($1)`, [
    [JobQueues.BULK_LOAD, JobQueues.RASTER_LOAD, JobQueues.FAILED_LOADS, JobQueues.NOTIFICATION_EMAIL],
  ]);
  return count;
};

const countOf = async (queue: JobQueues): Promise<number> => {
  const [{ count }] = await (
    await getDataSource()
  ).query(`SELECT count(*)::int AS count FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1`, [queue]);
  return count;
};

/** Until no load, Email Event or email is left to do: what was going to be sent has been sent by then. */
const settle = async () => {
  for (let i = 0; i < 150; i++) {
    if ((await unfinishedJobs()) === 0) return;
    await sleep(200);
  }
  throw new Error(`Still unfinished: ${JSON.stringify(await emailJobs())}`);
};

const sentTo = () => server.emails.map(({ to }) => to.join()).sort();
// Sent in lines of at most 76 characters, each cut marked by a =, and any = written =3D
const textOf = (index: number) => server.emails[index]!.content.replaceAll('=\r\n', '').replaceAll('=3D', '=');

beforeAll(async () => {
  await (await getDataSource()).query(`DROP SCHEMA IF EXISTS ${PG_BOSS_SCHEMA} CASCADE;`);
  await initPgBoss();
});

afterAll(async () => {
  await stopPgBoss();
});

beforeEach(async () => {
  await (await getDataSource()).query(`DELETE FROM ${PG_BOSS_SCHEMA}.job`);
  server = await startSmtpServer();
  useSmtpServer(server);
  await saveSettings();
});

afterEach(async () => {
  jest.restoreAllMocks();
  await server.close();
});

describe('a load', () => {
  const LOADERS = {
    [JobQueues.BULK_LOAD]: () => jest.spyOn(BulkLoaderModule, 'processBulkLoad'),
    [JobQueues.RASTER_LOAD]: () => jest.spyOn(RasterLoaderModule, 'processRasterLoad'),
  };
  type LoadQueue = keyof typeof LOADERS;
  const BOTH: LoadQueue[] = [JobQueues.BULK_LOAD, JobQueues.RASTER_LOAD];
  let dataset: DatasetEntity;

  beforeEach(async () => {
    dataset = await addUnpublishedDataset('Soils of Kenya & Uganda', [0, 0, 1, 1]);
  });

  const load = async (queue: LoadQueue = JobQueues.BULK_LOAD, dataset_id = dataset.slug) =>
    (await getPgBoss().send(queue, { type: queue, dataset_id, created_by: 'admin@example.com', isDataAdmin: true }))!;
  /** What a loader does first when it has a File to load. */
  const findFile = (job: { id: string }) => markLoadsFiles(job.id);
  const link = () => `https://staging.example.org/admin/datasets/edit/${dataset.slug}`;

  /** As a worker that goes away leaves its job: failed by pg-boss, which gives it another Attempt if one is left. */
  const interrupt = (id: string) => getPgBoss().fail(JobQueues.BULK_LOAD, id, { value: { message: 'job heartbeat timeout' } });
  const startRetryNow = async (id: string, queue: JobQueues = JobQueues.BULK_LOAD) =>
    (await getDataSource()).query(`UPDATE ${PG_BOSS_SCHEMA}.job SET start_after = now() WHERE id = $1 AND name = $2`, [id, queue]);

  it.each(BOTH)('(%s) that finishes sends one email to each Admin Recipient that chose it', async queue => {
    LOADERS[queue]().mockImplementation(findFile);

    await load(queue);
    await settle();

    expect(sentTo()).toEqual(['all@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('Subject: Load finished: Soils of Kenya & Uganda');
    expect(textOf(0)).toContain('Soils of Kenya &amp; Uganda');
    expect(textOf(0)).toContain(`href="${link()}"`);
  });

  it.each(BOTH)('(%s) that fails sends one email with the reason, and none of the raw error', async queue => {
    LOADERS[queue]().mockRejectedValue(new JobError('BL_MISSING_COLUMN_MAPPING', { file_name: 'samples.csv' }, 'raw detail'));

    await load(queue);
    await settle();

    expect(sentTo()).toEqual(['all@example.com', 'failures@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('Subject: Load failed: Soils of Kenya & Uganda');
    expect(textOf(0)).toContain('The column mapping for &#39;samples.csv&#39; has not been configured yet.');
    expect(textOf(0)).toContain(`href="${link()}"`);
    expect(JSON.stringify(await emailJobs())).not.toContain('raw detail');
  });

  it('that fails with an unexpected error keeps its text out of the email', async () => {
    LOADERS[JobQueues.BULK_LOAD]().mockRejectedValue(new Error('violates check constraint "chk_secret"'));

    await load();
    await settle();

    expect(server.emails).toHaveLength(3);
    expect(textOf(0)).toContain('An unexpected error occurred during processing.');
    expect(JSON.stringify(await emailJobs())).not.toContain('chk_secret');
  });

  const useLastAttempt = async (id: string) =>
    (await getDataSource()).query(`UPDATE ${PG_BOSS_SCHEMA}.job SET retry_count = retry_limit WHERE id = $1 AND name = $2`, [
      id,
      JobQueues.BULK_LOAD,
    ]);
  /** Until the queue has a job in that state. Returns its id. */
  const waitForJob = async (queue: JobQueues, state: string): Promise<string> => {
    for (let i = 0; i < 100; i++) {
      const [job] = await (
        await getDataSource()
      ).query(`SELECT id FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1 AND state = $2`, [queue, state]);
      if (job) return job.id;
      await sleep(100);
    }
    throw new Error(`${queue} never had a job in the state ${state}`);
  };
  const waitForState = async (id: string, state: 'retry' | 'completed') => {
    for (let i = 0; i < 100; i++) {
      if ((await getPgBoss().findJobs(JobQueues.BULK_LOAD, { id }))[0]?.state === state) return;
      await sleep(100);
    }
    throw new Error(`Never reached the state ${state}`);
  };

  it('that is interrupted sends nothing until a later Attempt finishes, then one email', async () => {
    let leave = () => {};
    const loader = LOADERS[JobQueues.BULK_LOAD]();
    loader.mockImplementationOnce(async job => {
      await findFile(job);
      await interrupt(job.id);
      await new Promise<void>(resolve => (leave = resolve));
    });
    // The first Attempt loaded every File, so this one finds none
    loader.mockImplementationOnce(async () => {});

    const id = await load();
    await waitForState(id, 'retry');
    // Longer than a worker takes to pick up a job
    await sleep(3000);
    expect(await emailJobs()).toEqual([]);

    // The worker went away
    leave();
    await startRetryNow(id);
    await settle();

    expect(loader).toHaveBeenCalledTimes(2);
    expect(sentTo()).toEqual(['all@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('Subject: Load finished');
  });

  // docs/adr/0079: a worker that loses its job while still alive isn't stopped
  it.each([
    ['one Load finished email when the next one finishes too', async () => {}, 'Load finished', ['all@example.com', 'loads@example.com']],
    [
      'one Load failed email when the next one fails',
      async () => {
        throw new JobError('BL_RECORD_WRITE_FAILED');
      },
      'Load failed',
      ['all@example.com', 'failures@example.com', 'loads@example.com'],
    ],
  ])('that finishes after losing its job sends %s', async (_label, nextAttempt, subject, addresses) => {
    const loader = LOADERS[JobQueues.BULK_LOAD]();
    loader.mockImplementationOnce(async job => {
      await findFile(job);
      await interrupt(job.id);
    });
    loader.mockImplementationOnce(nextAttempt);

    const id = await load();
    await waitForState(id, 'retry');
    await startRetryNow(id);
    await settle();

    expect(loader).toHaveBeenCalledTimes(2);
    expect(sentTo()).toEqual(addresses);
    expect(textOf(0)).toContain(`Subject: ${subject}`);
  });

  // pg-boss completes a job by its id alone, so the late Attempt completes the one the next Attempt is running
  it.each([
    ['finishes too', async () => {}],
    [
      'fails',
      async () => {
        throw new JobError('BL_RAW_TABLE_NOT_FOUND');
      },
    ],
  ])('that finishes after losing its job, while the next one runs, sends one Load finished email when that one %s', async (_label, end) => {
    let finishFirst = () => {};
    let finishSecond = () => {};
    const loader = LOADERS[JobQueues.BULK_LOAD]();
    loader.mockImplementationOnce(async job => {
      const wait = new Promise<void>(resolve => (finishFirst = resolve));
      await findFile(job);
      await interrupt(job.id);
      await wait;
    });
    loader.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => (finishSecond = resolve));
      await end();
    });

    const id = await load();
    await waitForState(id, 'retry');
    await startRetryNow(id);
    for (let i = 0; i < 100 && loader.mock.calls.length < 2; i++) await sleep(100);
    finishFirst();
    await waitForState(id, 'completed');
    finishSecond();
    // Longer than a worker takes to pick up a job
    await sleep(3000);
    await settle();

    expect(loader).toHaveBeenCalledTimes(2);
    expect(sentTo()).toEqual(['all@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('Subject: Load finished');
    expect(await countOf(JobQueues.FAILED_LOADS)).toBe(0);
  });

  it('sends one email when its worker dies after queueing it, so that the load runs again', async () => {
    const loader = LOADERS[JobQueues.BULK_LOAD]().mockImplementation(findFile);
    const { sendToEmailQueue } = NotificationEmailJobModule;
    jest.spyOn(NotificationEmailJobModule, 'sendToEmailQueue').mockImplementationOnce(async (...args) => {
      const id = await sendToEmailQueue(...args);
      await interrupt(args[2]!);
      return id;
    });

    const id = await load();
    await waitForState(id, 'retry');
    await startRetryNow(id);
    await settle();

    expect(loader).toHaveBeenCalledTimes(2);
    expect(sentTo()).toEqual(['all@example.com', 'loads@example.com']);
  });

  it.each([
    ['finishes', async () => {}],
    [
      'fails',
      async () => {
        throw new JobError('BL_RECORD_WRITE_FAILED');
      },
    ],
  ])('that was cancelled sends nothing when it %s', async (_label, end) => {
    const loader = LOADERS[JobQueues.BULK_LOAD]().mockImplementation(async job => {
      await findFile(job);
      await getPgBoss().cancel(JobQueues.BULK_LOAD, job.id);
      await end();
    });

    await load();
    for (let i = 0; i < 100 && loader.mock.calls.length === 0; i++) await sleep(100);
    // Longer than a worker takes to pick up a job
    await sleep(3000);

    expect(await emailJobs()).toEqual([]);
    expect(await countOf(JobQueues.FAILED_LOADS)).toBe(0);
  });

  it('whose last Attempt is interrupted sends one Load failed email', async () => {
    let leave = () => {};
    LOADERS[JobQueues.BULK_LOAD]().mockImplementationOnce(async job => {
      await useLastAttempt(job.id);
      await interrupt(job.id);
      await new Promise<void>(resolve => (leave = resolve));
    });

    await load();
    for (let i = 0; i < 100 && (await emailJobs()).length === 0; i++) await sleep(100);
    await settle();
    leave();

    expect(sentTo()).toEqual(['all@example.com', 'failures@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('The job was interrupted before it could finish.');
  });

  it('whose Load failed email could not be queued at first still says why it ended', async () => {
    jest.spyOn(log, 'error').mockImplementation(() => {});
    let leave = () => {};
    LOADERS[JobQueues.BULK_LOAD]().mockImplementationOnce(async job => {
      await useLastAttempt(job.id);
      await interrupt(job.id);
      await new Promise<void>(resolve => (leave = resolve));
    });
    jest.spyOn(NotificationEmailJobModule, 'sendToEmailQueue').mockRejectedValueOnce(new Error('connection terminated'));

    await load();
    const copy = await waitForJob(JobQueues.FAILED_LOADS, 'retry');
    await startRetryNow(copy, JobQueues.FAILED_LOADS);
    await settle();
    leave();

    expect(sentTo()).toEqual(['all@example.com', 'failures@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('The job was interrupted before it could finish.');
  });

  it('that pg-boss could not record as completed sends only its Load finished email', async () => {
    const loader = LOADERS[JobQueues.BULK_LOAD]().mockImplementation(findFile);
    const { sendToEmailQueue } = NotificationEmailJobModule;
    jest.spyOn(NotificationEmailJobModule, 'sendToEmailQueue').mockImplementationOnce(async (...args) => {
      const id = await sendToEmailQueue(...args);
      // What pg-boss does when the statement that completes the job throws
      await getPgBoss().fail(JobQueues.BULK_LOAD, args[2]!, new Error('Connection terminated unexpectedly'));
      return id;
    });

    const id = await load();
    await waitForState(id, 'retry');
    await startRetryNow(id);
    await settle();

    // Its next Attempt fails it for good without running it, as it was not interrupted
    expect(loader).toHaveBeenCalledTimes(1);
    expect(await countOf(JobQueues.FAILED_LOADS)).toBe(1);
    expect(sentTo()).toEqual(['all@example.com', 'loads@example.com']);
    expect(textOf(0)).toContain('Subject: Load finished');
  });

  it.each(BOTH)('(%s) that had nothing to load sends nothing', async queue => {
    LOADERS[queue]().mockImplementation(async () => {});

    const id = await load(queue);
    await settle();

    expect((await getPgBoss().findJobs(queue, { id }))[0]!.state).toBe('completed');
    expect(await emailJobs()).toEqual([]);
  });

  it('with the real loader sends an email for the load that has a File, and none for the next one, which has nothing left', async () => {
    const options = structuredClone(syntheticIngestionDataOptions);
    delete options.columnMapping.bdfi33.max_val;
    delete options.columnMapping.bdfiod.min_val;
    const { dataset: withFile } = await addSyntheticIngestionData(options);
    const auth = { Authorization: `Bearer ${signInternalRequestToken()}` };
    jest
      .spyOn(BulkLoaderModule, 'makeRequest')
      .mockImplementation(async (slug: string, mappingId: string, payload: any) =>
        request(app).post(`/datasets/${slug}/dataset-file-mapping/${mappingId}/soil-data`).set(auth).send(payload),
      );

    await load(JobQueues.BULK_LOAD, withFile.slug);
    await settle();
    expect(sentTo()).toEqual(['all@example.com', 'loads@example.com']);

    const next = await load(JobQueues.BULK_LOAD, withFile.slug);
    await settle();
    expect((await getPgBoss().findJobs(JobQueues.BULK_LOAD, { id: next }))[0]!.state).toBe('completed');
    expect(server.emails).toHaveLength(2);
  });

  it('still counts as done when its email could not be queued', async () => {
    const error = jest.spyOn(log, 'error').mockImplementation(() => {});
    LOADERS[JobQueues.BULK_LOAD]().mockImplementation(findFile);
    jest.spyOn(NotificationEmailJobModule, 'sendToEmailQueue').mockRejectedValue(new Error('connection terminated'));

    const id = await load();
    await settle();

    expect((await getPgBoss().findJobs(JobQueues.BULK_LOAD, { id }))[0]!.state).toBe('completed');
    expect(error).toHaveBeenCalledWith('Email Event not queued', { event: LOAD_FINISHED, job_id: id, error: 'connection terminated' });
    expect(server.connections).toBe(0);
  });

  it.each([
    ['the main switch is off', () => saveSettings({ enabled: false })],
    ['the deployment has no address for its links', async () => void delete process.env.APP_BASE_URL],
  ])('sends nothing when %s, and leaves no failed email behind', async (_label, arrange) => {
    await arrange();
    const loader = LOADERS[JobQueues.BULK_LOAD]();
    loader.mockImplementationOnce(findFile);
    loader.mockRejectedValueOnce(new JobError('BL_RECORD_WRITE_FAILED'));

    await load();
    await load();
    await settle();

    expect(loader).toHaveBeenCalledTimes(2);
    expect(server.connections).toBe(0);
    const jobs = await emailJobs();
    expect(jobs.filter(({ data }) => 'to' in data)).toEqual([]);
    expect(jobs.every(({ state }) => state === 'completed')).toBe(true);
  });
});

describe('the failed-loads queue', () => {
  it('leaves its job to a retry when the email cannot be queued, then queues it once', async () => {
    jest.spyOn(log, 'error').mockImplementation(() => {});
    const dataset = await addUnpublishedDataset('Kenya', [0, 0, 1, 1]);
    const output = { value: { message: 'job heartbeat timeout' } };
    const job = { id: '01a2a386-78fb-7d94-b32c-696538ccc23f', data: { dataset_id: dataset.slug }, retryCount: 0, output };
    const attempt = () => attemptFailedLoad(job as unknown as JobWithMetadata<FailedLoadJob>);
    const send = jest.spyOn(NotificationEmailJobModule, 'sendToEmailQueue').mockRejectedValueOnce(new Error('connection terminated'));

    expect(await attempt()).toEqual({ id: job.id, status: 'failed', output });
    expect(await attempt()).toEqual({ id: job.id, status: 'completed' });
    expect(await attempt()).toEqual({ id: job.id, status: 'completed' });

    expect(send).toHaveBeenCalledTimes(3);
    await settle();
    expect(sentTo()).toEqual(['all@example.com', 'failures@example.com', 'loads@example.com']);
  });

  it.each([
    ['the monitor', { value: { message: 'job timed out' } }],
    ['the live worker', { name: 'Error', message: 'handler execution exceeded 86399s' }],
  ])('says that a load ran too long when %s ended it', async (_, output) => {
    const dataset = await addUnpublishedDataset('Kenya', [0, 0, 1, 1]);
    const job = { id: '01a2a386-78fb-7d94-b32c-696538ccc23f', data: { dataset_id: dataset.slug }, retryCount: 0, output };

    await attemptFailedLoad(job as unknown as JobWithMetadata<FailedLoadJob>);
    await settle();

    expect(textOf(0)).toContain('The job ran for longer than allowed and was stopped.');
  });

  it('is not shown to the admin whose load it copies', async () => {
    const auth = { Authorization: `Bearer ${await getDataAdminToken()}` };
    jest.spyOn(BulkLoaderModule, 'processBulkLoad').mockRejectedValue(new JobError('BL_RECORD_WRITE_FAILED'));
    const dataset = await addUnpublishedDataset('Kenya', [0, 0, 1, 1]);
    const load: Pick<BulkLoadJob, 'type' | 'dataset_id'> = { type: JobQueues.BULK_LOAD, dataset_id: dataset.slug };

    const { id } = (await request(app).post('/jobs').set(auth).send(load).expect(201)).body;
    await settle();

    const [copy] = await (await getDataSource()).query(`SELECT id FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1`, [JobQueues.FAILED_LOADS]);
    expect(copy.id).not.toBe(id);
    expect((await request(app).get(`/jobs/${copy.id}`).set(auth)).statusCode).toBe(404);
    const listed: { id: string }[] = (await request(app).get('/jobs').set(auth).expect(200)).body;
    expect(listed.map(job => job.id)).toEqual([id]);
  });
});

describe('a User Request', () => {
  const JANE = 'jane@example.com';
  const ABOUT_JANE = { message: 'For my thesis', requester_name: 'Jane Doe', country: 'NL', organisation: 'Wageningen University' };
  const ADMIN = 'https://staging.example.org/admin/user-requests';
  let janeToken: string;
  let kenya: DatasetEntity;
  let ghana: DatasetEntity;

  beforeAll(() => {
    // Ahead of useSmtpServer, as making a token resets the environment
    janeToken = getUserToken('jane-sub', JANE);
  });

  beforeEach(async () => {
    kenya = await addDataset('Kenya', [0, 0, 1, 1]);
    ghana = await addDataset('Ghana', [0, 0, 1, 1]);
    await (await getEntityManager())
      .getRepository(JsonStorage)
      .save({ id: THEME_CONFIG_ID, data: { userRequests: { moreData: true, wrongData: true, suggestion: true } } });
  });

  const makePrivate = async () => {
    const repo = (await getEntityManager()).getRepository(DatasetEntity);
    await repo.update([kenya.id, ghana.id], { visibility: 'private', allow_access_requests: true });
  };
  const send = (body: object) =>
    request(app)
      .post('/user-requests')
      .set('Authorization', `Bearer ${janeToken}`)
      .send({ ...ABOUT_JANE, ...body });
  const askForAccess = () => send({ kind: 'access', datasets: [kenya.slug, ghana.slug], capabilities: ['preview'] });

  it.each([
    ['access', 'Access to private data', 'Kenya, Ghana', '/private-datasets', askForAccess],
    [
      'more_data',
      'More data',
      'none',
      '/additional-data',
      () => send({ kind: 'more_data', requested_data: 'Clay', location_name: 'Nakuru' }),
    ],
    ['wrong_data', 'Wrong data', 'Kenya', '', () => send({ kind: 'wrong_data', datasets: [kenya.slug] })],
    ['suggestion', 'Suggestion', 'none', '', () => send({ kind: 'suggestion' })],
  ])('of kind %s sends one email to each Admin Recipient that chose it', async (kind, name, datasets, path, create) => {
    if (kind === 'access') await makePrivate();

    expect((await create()).statusCode).toBe(201);
    await settle();

    expect(sentTo()).toEqual(['all@example.com', 'requests@example.com']);
    expect(textOf(0)).toContain(`Subject: New request: ${name}`);
    expect(textOf(0)).toContain(`Datasets: ${datasets}<`);
    expect(textOf(0)).toContain(`href="${ADMIN}${path}"`);
  });

  it('never puts who made it, or what they wrote, in an email or its job', async () => {
    await makePrivate();
    await askForAccess().expect(201);
    await send({ kind: 'more_data', requested_data: 'Clay', location_name: 'Nakuru', organisation_website: 'wur.nl' }).expect(201);
    await settle();

    expect(server.emails).toHaveLength(4);
    const everything = JSON.stringify([await emailJobs(), server.emails.map((_, index) => textOf(index))]);
    for (const personal of [JANE, 'jane-sub', ...Object.values(ABOUT_JANE).filter(value => value !== 'NL'), 'Clay', 'Nakuru', 'wur.nl']) {
      expect(everything).not.toContain(personal);
    }
  });

  it('that is refused sends nothing', async () => {
    await makePrivate();
    await askForAccess().expect(201);
    await askForAccess().expect(409);
    await settle();

    expect(server.emails).toHaveLength(2);
  });

  it.each([
    ['its email could not be queued', async () => {}],
    ['something failed after its email was queued', NotificationEmailJobModule.sendToEmailQueue],
  ])('is not saved, and leaves no email behind, when %s', async (_label, queueEmail) => {
    jest.spyOn(NotificationEmailJobModule, 'sendToEmailQueue').mockImplementation(async (...args) => {
      await queueEmail(...args);
      throw new Error('connection terminated');
    });

    expect((await send({ kind: 'suggestion' })).statusCode).toBe(500);

    const [{ count }] = await (await getEntityManager()).query(`SELECT count(*)::int AS count FROM user_requests`);
    expect(count).toBe(0);
    expect(await emailJobs()).toEqual([]);
  });

  it('is saved, with no email, on a deployment that has no address for its links', async () => {
    delete process.env.APP_BASE_URL;

    await send({ kind: 'suggestion' }).expect(201);

    expect(await emailJobs()).toEqual([]);
  });
});

describe('attemptAdminEmailEvent', () => {
  const data: AdminEmailEventJob = {
    event: USER_REQUEST_ARRIVED,
    values: { request_kind: 'Suggestion', dataset_names: 'none', request_link: 'https://staging.example.org/admin/user-requests' },
  };
  const attempt = () => attemptAdminEmailEvent({ id: 'job-1', data, retryCount: 0, retryLimit: 29 } as JobWithMetadata<AdminEmailEventJob>);

  it('queues an email for everyone or for nobody, and leaves a failure to a retry', async () => {
    jest.spyOn(log, 'error').mockImplementation(() => {});
    const { enqueueNotificationEmail } = NotificationEmailJobModule;
    jest
      .spyOn(NotificationEmailJobModule, 'enqueueNotificationEmail')
      .mockImplementationOnce(enqueueNotificationEmail)
      .mockRejectedValueOnce(new Error('connection terminated'));

    expect(await attempt()).toEqual({ id: 'job-1', status: 'failed', output: { message: 'connection terminated' } });
    expect(await emailJobs()).toEqual([]);

    expect(await attempt()).toEqual({ id: 'job-1', status: 'completed' });
    await settle();
    expect(sentTo()).toEqual(['all@example.com', 'requests@example.com']);
  });

  it.each([
    ['the main switch is off', () => saveSettings({ enabled: false })],
    ['nobody chose the event', () => saveSettings({ admin_recipients: [{ email: 'loads@example.com', events: [LOAD_FINISHED] }] })],
    ['nothing was ever saved', async () => (await getEntityManager()).getRepository(JsonStorage).delete({ id: EMAIL_SETTINGS_CONFIG_ID })],
    ['the deployment has no mail server', async () => void delete process.env.SMTP_HOST],
  ])('queues nothing, and is done, when %s', async (_label, arrange) => {
    await arrange();

    expect(await attempt()).toEqual({ id: 'job-1', status: 'completed' });

    expect(await emailJobs()).toEqual([]);
  });

  it('logs how many emails it queued, and no address', async () => {
    const info = jest.spyOn(log, 'info').mockImplementation(() => {});

    await attempt();

    expect(info).toHaveBeenCalledWith('Email Event handled', { event: USER_REQUEST_ARRIVED, job_id: 'job-1', emails: 2 });
    await settle();
  });
});
