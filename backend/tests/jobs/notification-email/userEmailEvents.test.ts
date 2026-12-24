import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import request from 'supertest';
import { app } from '../../../src/app';
import { EMAIL_SETTINGS_CONFIG_ID, THEME_CONFIG_ID } from '../../../src/constants/constants';
import DatasetEntity from '../../../src/entities/Dataset';
import { JsonStorage } from '../../../src/entities/JsonStorage';
import type { NotificationEmailJob } from '../../../src/interfaces/Job';
import * as NotificationEmailJobModule from '../../../src/jobs/notification-email/NotificationEmailJob';
import { getPgBoss, initPgBoss, PG_BOSS_SCHEMA, stopPgBoss } from '../../../src/services/PgBoss';
import type { EmailSettings } from '../../../src/types/EmailSettings';
import { EmailEvent, JobQueues } from '../../../src/types/enums';
import { getDataSource, getEntityManager } from '../../../src/utils/data-source';
import { addDataset } from '../../../src/utils/mock';
import { log } from '../../../src/utils/logger';
import { sleep } from '../../../src/utils/utils';
import { getSuperAdminToken, getUserToken } from '../../helper';
import { SmtpServer, startSmtpServer, useSmtpServer } from '../../smtp-server';

const { ACCESS_REQUEST_DECIDED, USER_REQUEST_CLOSED, INVITE_SENT } = EmailEvent;

const JANE = 'jane@example.com';
const ABOUT_JANE = { message: 'For my thesis', requester_name: 'Jane Doe', country: 'NL', organisation: 'Wageningen University' };
const PROFILE = 'https://staging.example.org/profile/data-requests';

let server: SmtpServer;
let adminToken: string;
let janeToken: string;
let bobToken: string;
let kenya: DatasetEntity;
let ghana: DatasetEntity;

const saveSettings = async (settings: Partial<EmailSettings> = {}) =>
  (await getEntityManager()).getRepository(JsonStorage).save({
    id: EMAIL_SETTINGS_CONFIG_ID,
    data: {
      enabled: true,
      admin_recipients: [],
      user_events: { [ACCESS_REQUEST_DECIDED]: true, [USER_REQUEST_CLOSED]: true, [INVITE_SENT]: true },
      templates: {},
      ...settings,
    },
  });

const turnOffEmails = async (subject: string) =>
  (await getDataSource()).query(`INSERT INTO preferences (subject, data) VALUES ($1, '{"notification_emails": false}')`, [subject]);

type EmailJobRow = { state: string; data: NotificationEmailJob };

/** The jobs with an address. An Email Event for the Admin Recipients, which every new User Request queues, has none. */
const emailJobs = async (): Promise<EmailJobRow[]> =>
  (await getDataSource()).query(`SELECT state, data FROM ${PG_BOSS_SCHEMA}.job WHERE name = $1 AND data ? 'to' ORDER BY created_on`, [
    JobQueues.NOTIFICATION_EMAIL,
  ]);

/** Until no email is left to send. */
const settle = async () => {
  for (let i = 0; i < 100; i++) {
    if ((await emailJobs()).every(({ state }) => state === 'completed')) return;
    await sleep(200);
  }
  throw new Error(`Still unfinished: ${JSON.stringify(await emailJobs())}`);
};

/** Until the mail server turned it away, so it waits for a retry. */
const waitForRetry = async () => {
  for (let i = 0; i < 50 && (await emailJobs())[0]?.state !== 'retry'; i++) await sleep(200);
};
const sendWaiting = async () => {
  delete server.answers.CONNECT;
  await getPgBoss()
    .getDb()
    .executeSql(`UPDATE ${PG_BOSS_SCHEMA}.job SET start_after = now() WHERE name = $1`, [JobQueues.NOTIFICATION_EMAIL]);
  await settle();
};

// Sent in lines of at most 76 characters, each cut marked by a =, and any = written =3D
const textOf = (index: number) => server.emails[index]!.content.replaceAll('=\r\n', '').replaceAll('=3D', '=');

const post = (path: string, token: string, body: object) => request(app).post(path).set('Authorization', `Bearer ${token}`).send(body);

const ask = async (body: object): Promise<string> =>
  (await post('/user-requests', janeToken, { ...ABOUT_JANE, ...body }).expect(201)).body.id;
const askForBoth = () => ask({ kind: 'access', datasets: [kenya.slug, ghana.slug], capabilities: ['preview'] });
const decide = (id: string, decisions: object[]) => post(`/user-requests/${id}/decisions`, adminToken, { decisions });
const close = (id: string, reason?: string) => post(`/user-requests/${id}/close`, adminToken, { reason });
const withdraw = (id: string) => request(app).delete(`/user-requests/${id}`).set('Authorization', `Bearer ${janeToken}`);
const invite = (body: object = {}) =>
  post('/invites', adminToken, { grants: { datasets: { [kenya.slug]: ['preview'] } }, recipient: JANE, ...body });

beforeAll(async () => {
  // Ahead of useSmtpServer, as making a token resets the environment
  adminToken = await getSuperAdminToken();
  janeToken = getUserToken('jane-sub', JANE);
  bobToken = getUserToken('bob-sub', 'bob@example.com');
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
  kenya = await addDataset('Kenya', [0, 0, 1, 1]);
  ghana = await addDataset('Ghana & Togo', [0, 0, 1, 1]);
  const manager = await getEntityManager();
  await manager.getRepository(DatasetEntity).update([kenya.id, ghana.id], { visibility: 'private', allow_access_requests: true });
  await manager
    .getRepository(JsonStorage)
    .save({ id: THEME_CONFIG_ID, data: { userRequests: { moreData: true, wrongData: true, suggestion: true } } });
});

afterEach(async () => {
  jest.restoreAllMocks();
  await server.close();
});

describe('An Access Request', () => {
  it('sends its requester one email for each decide call, with every Dataset decided in it', async () => {
    const id = await askForBoth();

    await decide(id, [
      { dataset: kenya.slug, approve: true, reason: ' Good luck! ' },
      { dataset: ghana.slug, approve: false, reason: 'Good luck!' },
    ]).expect(200);
    await settle();

    expect(server.emails.map(({ to }) => to)).toEqual([[JANE]]);
    expect(textOf(0)).toContain('Subject: Your access request has an answer');
    expect(textOf(0)).toContain('<p>Kenya: approved<br>Ghana &amp; Togo: denied<br>Good luck!</p>');
    expect(textOf(0)).toContain(`href="${PROFILE}/private-datasets"`);
  });

  it('keeps each message with the Datasets it is about', async () => {
    const id = await askForBoth();

    await decide(id, [
      { dataset: kenya.slug, approve: true },
      { dataset: ghana.slug, approve: false, reason: 'Not ready yet' },
    ]).expect(200);
    await settle();

    expect(textOf(0)).toContain('<p>Kenya: approved<br><br>Ghana &amp; Togo: denied<br>Not ready yet</p>');
  });

  it('sends one email per call when its Datasets are decided one at a time', async () => {
    const id = await askForBoth();

    await decide(id, [{ dataset: kenya.slug, approve: true }]).expect(200);
    await settle();
    await decide(id, [{ dataset: ghana.slug, approve: false }]).expect(200);
    await settle();

    expect(server.emails).toHaveLength(2);
    expect(textOf(0)).toContain('<p>Kenya: approved</p>');
    expect(textOf(1)).toContain('<p>Ghana &amp; Togo: denied</p>');
  });

  it('sends nothing for a decision that was refused', async () => {
    const id = await askForBoth();
    await decide(id, [{ dataset: ghana.slug, approve: false }]).expect(200);

    await decide(id, [
      { dataset: kenya.slug, approve: true },
      { dataset: ghana.slug, approve: true },
    ]).expect(409);
    await settle();

    expect(server.emails).toHaveLength(1);
    expect(textOf(0)).not.toContain('Kenya');
  });

  it('sends nothing when its requester withdraws it', async () => {
    const id = await askForBoth();

    await withdraw(id).expect(204);

    expect(await emailJobs()).toEqual([]);
  });
});

describe('A User Request of another kind', () => {
  const askForMoreData = () => ask({ kind: 'more_data', requested_data: 'Clay', location_name: 'Nakuru' });

  it.each([
    ['more_data', 'More data', '/additional-data', askForMoreData],
    ['wrong_data', 'Wrong data', '', () => ask({ kind: 'wrong_data', datasets: [kenya.slug] })],
    ['suggestion', 'Suggestion', '', () => ask({ kind: 'suggestion' })],
  ])('(%s) sends its requester one email when an admin closes it', async (kind, name, path, create) => {
    if (kind === 'wrong_data') {
      await (await getEntityManager()).getRepository(DatasetEntity).update(kenya.id, { visibility: 'public' });
    }
    const id = await create();

    await close(id, ' We added <it>. ').expect(200);
    await settle();

    expect(server.emails.map(({ to }) => to)).toEqual([[JANE]]);
    expect(textOf(0)).toContain(`Subject: Your request is closed: ${name}`);
    expect(textOf(0)).toContain('<p>We added &lt;it&gt;.</p>');
    expect(textOf(0)).toContain(`href="${PROFILE}${path}"`);
  });

  it('sends the email without a message when the admin wrote none', async () => {
    await close(await askForMoreData()).expect(200);
    await settle();

    expect(textOf(0)).toContain('<p>Your request is closed: More data</p>\r\n<p></p>');
  });

  it('sends nothing when its requester withdraws it, nor when an admin then tries to close it', async () => {
    const id = await askForMoreData();

    await withdraw(id).expect(204);
    await close(id, 'Too late').expect(409);

    expect(await emailJobs()).toEqual([]);
  });
});

it("saves and emails an admin's message that ends in half an emoji", async () => {
  const access = await askForBoth();
  const suggestion = await ask({ kind: 'suggestion' });
  const cut = 'Thank you \ud83d';

  const decided = await decide(access, [{ dataset: kenya.slug, approve: true, reason: cut }]).expect(200);
  const closed = await close(suggestion, cut).expect(200);

  const whole = 'Thank you \ufffd';
  expect([decided.body.items[1].reason, closed.body.reason]).toEqual([whole, whole]);
  expect((await emailJobs()).map(({ data }) => data.values)).toEqual([
    expect.objectContaining({ decisions: `Kenya: approved\n${whole}` }),
    expect.objectContaining({ admin_message: whole }),
  ]);
  await settle();
});

it("never puts the requester's own text in an email or its job", async () => {
  await decide(await askForBoth(), [{ dataset: kenya.slug, approve: true }]).expect(200);
  await close(await ask({ kind: 'more_data', requested_data: 'Clay', location_name: 'Nakuru', organisation_website: 'wur.nl' })).expect(
    200,
  );
  await settle();

  expect(server.emails).toHaveLength(2);
  const everything = JSON.stringify([await emailJobs(), server.emails.map((_, index) => textOf(index))]);
  for (const own of [...Object.values(ABOUT_JANE).filter(value => value !== 'NL'), 'Clay', 'Nakuru', 'wur.nl']) {
    expect(everything).not.toContain(own);
  }
});

describe('An Invite', () => {
  it('sends its recipient a link that redeems it', async () => {
    const { body } = await invite({ recipient: 'Jane@Example.com', expires_in_days: 3 }).expect(201);
    await settle();

    expect(body.email_status).toBe('queued');
    expect(server.emails.map(({ to }) => to)).toEqual([[JANE]]);
    const token = /href="https:\/\/staging\.example\.org\/invite#([^"]+)"/.exec(textOf(0))?.[1];
    expect(token).toBe(body.token);
    const lastDay = new Date(body.expires_at).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' });
    expect(textOf(0)).toContain(`The invite expires on ${lastDay}.`);
    await post('/invites/redeem', janeToken, { token: token! }).expect(200);
  });

  it('that names nobody sends nothing, and says so', async () => {
    const { body } = await invite({ recipient: undefined }).expect(201);

    expect(body.email_status).toBe('no_recipient');
    expect(await emailJobs()).toEqual([]);
  });

  describe('whose email waits for the mail server', () => {
    const CONFIG = 'plugin:dashboards:dashboards:1';
    const asAdmin = { Authorization: '' };

    beforeEach(async () => {
      asAdmin.Authorization = `Bearer ${adminToken}`;
      await request(app).put(`/configs/${CONFIG}`).set(asAdmin).send({ title: 'Dashboard' }).expect(200);
    });

    it.each<[string, (sent: { id: string; token: string }) => Promise<unknown>, number]>([
      ['is still good', async () => null, 1],
      ['is withdrawn', ({ id }) => request(app).delete(`/invites/${id}`).set(asAdmin).expect(204), 0],
      ['has nothing left to grant', () => request(app).delete(`/configs/${CONFIG}`).set(asAdmin).expect(204), 0],
      ['is used', ({ token }) => post('/invites/redeem', janeToken, { token }).expect(200), 0],
      [
        'has expired',
        async ({ id }) => (await getDataSource()).query(`UPDATE invites SET expires_at = now() - interval '1 minute' WHERE id = $1`, [id]),
        0,
      ],
    ])('and that %s by then', async (_label, change, emails) => {
      const info = jest.spyOn(log, 'info').mockImplementation(() => {});
      server.answers.CONNECT = '421 Busy';
      const { body } = await invite({ grants: { configs: { [CONFIG]: ['read'] } } }).expect(201);
      await waitForRetry();

      await change(body);
      await sendWaiting();

      expect(server.emails).toHaveLength(emails);
      const skipped = info.mock.calls.filter(([message]) => message === 'Notification Email not sent, as the Invite no longer works');
      expect(skipped.map(([, attributes]) => attributes)).toEqual(
        emails ? [] : [{ event: INVITE_SENT, job_id: expect.any(String), to: 'j•••@example.com' }],
      );
    });
  });

  it.each([
    ['still holds write', ['read', 'write'], 1, 200],
    ['no longer holds write', ['read'], 0, 403],
  ])('whose creator, not an admin, %s by the time its waiting email can go out', async (_label, capabilities, emails, status) => {
    const id = 'plugin:dashboards:dashboards:bob';
    await request(app).put(`/configs/${id}`).set('Authorization', `Bearer ${bobToken}`).send({ title: 'Dashboard' }).expect(200);
    server.answers.CONNECT = '421 Busy';
    const { body } = await post('/invites', bobToken, { grants: { configs: { [id]: ['read'] } }, recipient: JANE }).expect(201);
    await waitForRetry();

    const entitlements = { 'bob@example.com': capabilities };
    await request(app).put(`/configs/${id}/entitlements`).set('Authorization', `Bearer ${adminToken}`).send(entitlements).expect(200);
    await sendWaiting();

    expect(server.emails).toHaveLength(emails);
    await post('/invites/redeem', janeToken, { token: body.token }).expect(status);
  });

  it('that is refused sends nothing', async () => {
    await invite({ reusable: true }).expect(400);

    expect(await emailJobs()).toEqual([]);
  });
});

describe('Without an email', () => {
  const ON = { [ACCESS_REQUEST_DECIDED]: true, [USER_REQUEST_CLOSED]: true, [INVITE_SENT]: true };

  it.each<[string, string, () => Promise<unknown>]>([
    ['the person turned them off', 'turned_off_by_recipient', () => turnOffEmails(JANE)],
    ['the main switch is off', 'turned_off_by_admin', () => saveSettings({ enabled: false })],
    ['the switch of each event is off', 'turned_off_by_admin', () => saveSettings({ user_events: {} })],
    [
      'no settings were ever saved',
      'turned_off_by_admin',
      async () => (await getEntityManager()).getRepository(JsonStorage).delete({ id: EMAIL_SETTINGS_CONFIG_ID }),
    ],
    ['the deployment has no mail server', 'not_set_up', async () => delete process.env.SMTP_HOST],
    ['the deployment has no address for its links', 'not_set_up', async () => delete process.env.APP_BASE_URL],
  ])('all three are still done when %s, and the Invite says why', async (_label, status, arrange) => {
    const access = await askForBoth();
    const suggestion = await ask({ kind: 'suggestion' });
    await arrange();
    const info = jest.spyOn(log, 'info').mockImplementation(() => {});

    expect((await decide(access, [{ dataset: kenya.slug, approve: true }]).expect(200)).body.items[1].status).toBe('approved');
    expect((await close(suggestion, 'Done').expect(200)).body.status).toBe('finished');
    expect((await invite().expect(201)).body).toMatchObject({ status: 'pending', email_status: status });

    expect(await emailJobs()).toEqual([]);
    const lines = info.mock.calls.filter(([message]) => message === 'Notification Email not queued').map(([, attributes]) => attributes);
    expect(lines).toEqual(
      [ACCESS_REQUEST_DECIDED, USER_REQUEST_CLOSED, INVITE_SENT].map(event => ({ event, to: 'j•••@example.com', reason: status })),
    );
  });

  it('an Invite says so when the deployment has no sender address, while the others wait for it to be fixed', async () => {
    const access = await askForBoth();
    const suggestion = await ask({ kind: 'suggestion' });
    process.env.SMTP_FROM = 'SoilHive';

    await decide(access, [{ dataset: kenya.slug, approve: true }]).expect(200);
    await close(suggestion).expect(200);
    expect((await invite().expect(201)).body.email_status).toBe('not_set_up');

    for (let i = 0; i < 50 && !(await emailJobs()).every(({ state }) => state === 'retry'); i++) await sleep(200);
    expect((await emailJobs()).map(({ state, data }) => [data.event, state])).toEqual([
      [ACCESS_REQUEST_DECIDED, 'retry'],
      [USER_REQUEST_CLOSED, 'retry'],
    ]);
  });

  it.each([
    ['Access Request decided', ACCESS_REQUEST_DECIDED, 0],
    ['User Request closed', USER_REQUEST_CLOSED, 1],
    ['Invite sent', INVITE_SENT, 2],
  ])('the switch of %s stops that one only', async (_name, event, position) => {
    const access = await askForBoth();
    const suggestion = await ask({ kind: 'suggestion' });
    await saveSettings({ user_events: { ...ON, [event]: false } });

    await decide(access, [{ dataset: kenya.slug, approve: true }]).expect(200);
    await close(suggestion).expect(200);
    await invite().expect(201);

    const events = [ACCESS_REQUEST_DECIDED, USER_REQUEST_CLOSED, INVITE_SENT];
    expect((await emailJobs()).map(({ data }) => data.event)).toEqual(events.toSpliced(position, 1));
    await settle();
  });
});

describe.each([
  ['its email could not be queued', async () => null],
  ['something failed after its email was queued', NotificationEmailJobModule.sendToEmailQueue],
])('Nothing is saved, and no email left behind, when %s', (_label, queueEmail) => {
  const breakQueue = () =>
    jest.spyOn(NotificationEmailJobModule, 'enqueueNotificationEmail').mockImplementation(async (...args) => {
      await queueEmail(...args);
      throw new Error('connection terminated');
    });
  const count = async (sql: string): Promise<number> =>
    (await (await getEntityManager()).query(`SELECT count(*)::int AS count FROM ${sql}`))[0].count;

  it('for a decision', async () => {
    const id = await askForBoth();
    breakQueue();

    await decide(id, [{ dataset: kenya.slug, approve: true }]).expect(500);

    expect(await count(`user_request_items WHERE status = 'pending'`)).toBe(2);
    expect(await count(`entitlements WHERE id = '${JANE}'`)).toBe(0);
    expect(await emailJobs()).toEqual([]);
  });

  it('for a closed request', async () => {
    const id = await ask({ kind: 'suggestion' });
    breakQueue();

    await close(id, 'Done').expect(500);

    expect(await count(`user_requests WHERE status = 'pending'`)).toBe(1);
    expect(await emailJobs()).toEqual([]);
  });

  it('for an Invite', async () => {
    breakQueue();

    await invite().expect(500);

    expect(await count('invites')).toBe(0);
    expect(await emailJobs()).toEqual([]);
  });
});
