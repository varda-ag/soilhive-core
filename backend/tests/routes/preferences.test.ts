import { beforeEach, describe, expect, it } from '@jest/globals';
import type { ClientRequest } from 'http';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import PreferencesService from '../../src/services/PreferencesService';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { getMachineToken, getSuperAdminToken, getUserToken, getUserTokenWithoutEmail } from '../helper';

const read = (token: string) => request(app).get('/me/preferences').set('Authorization', `Bearer ${token}`);
const change = (token: string, body: object) => request(app).patch('/me/preferences').set('Authorization', `Bearer ${token}`).send(body);

const rows = async () => (await getDataSource()).query(`SELECT subject, data FROM preferences ORDER BY subject`);
/** Saves a key no request can send yet, as a later version would, to show what a change does to the other keys. */
const saveOtherKey = async (subject: string) =>
  (await getDataSource()).query(`INSERT INTO preferences (subject, data) VALUES ($1, '{"other_key": "kept"}')`, [subject]);
const hasTurnedOffEmails = async (email: string) => new PreferencesService().hasTurnedOffEmails(await getEntityManager(), email);

describe('/me/preferences', () => {
  let jane: string;
  let joe: string;

  beforeEach(() => {
    jane = getUserToken('jane-sub', 'Jane@Example.com');
    joe = getUserToken('joe-sub', 'joe@example.com');
  });

  it('is empty for a new person, who gets emails', async () => {
    const res = await read(jane);

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({});
    expect(await rows()).toEqual([]);
    expect(await hasTurnedOffEmails('jane@example.com')).toBe(false);
  });

  it('changes the keys in the body and keeps the others', async () => {
    await saveOtherKey('jane@example.com');

    const first = await change(jane, { notification_emails: false });
    expect(first.statusCode).toBe(StatusCodes.OK);
    expect(first.body).toEqual({ other_key: 'kept', notification_emails: false });

    expect((await change(jane, { notification_emails: true })).body).toEqual({ other_key: 'kept', notification_emails: true });
    expect((await read(jane)).body).toEqual({ other_key: 'kept', notification_emails: true });
  });

  it('fills in no default for a key left out', async () => {
    expect((await change(jane, {})).body).toEqual({});
    expect(await hasTurnedOffEmails('jane@example.com')).toBe(false);

    await change(jane, { notification_emails: false });
    expect((await change(jane, {})).body).toEqual({ notification_emails: false });
  });

  it('records when they last changed', async () => {
    await change(jane, { notification_emails: true });
    await (await getDataSource()).query(`UPDATE preferences SET created_at = '2026-01-01Z', updated_at = '2026-01-01Z'`);

    await change(jane, { notification_emails: false });

    const [row] = await (
      await getDataSource()
    ).query(`SELECT created_at = '2026-01-01Z' AS kept, updated_at > now() - interval '1 minute' AS moved FROM preferences`);
    expect(row).toEqual({ kept: true, moved: true });
  });

  it("keeps each person's own, under their email", async () => {
    await change(jane, { notification_emails: false });
    await change(joe, { notification_emails: true });

    expect((await read(jane)).body).toEqual({ notification_emails: false });
    expect((await read(joe)).body).toEqual({ notification_emails: true });
    expect(await rows()).toEqual([
      { subject: 'jane@example.com', data: { notification_emails: false } },
      { subject: 'joe@example.com', data: { notification_emails: true } },
    ]);
  });

  it('turns emails off and on again, whichever way the address is written', async () => {
    await change(jane, { notification_emails: false });
    expect(await hasTurnedOffEmails(' JANE@example.com')).toBe(true);
    expect(await hasTurnedOffEmails('joe@example.com')).toBe(false);

    await change(jane, { notification_emails: true });
    expect(await hasTurnedOffEmails('jane@example.com')).toBe(false);
  });

  it.each([
    ['an unknown key', { language: 'en' }],
    ['an unknown key next to a known one', { notification_emails: true, language: 'en' }],
    ['a switch that is text', { notification_emails: 'true' }],
    ['a switch that is null', { notification_emails: null }],
    ['a list', [{ notification_emails: true }]],
  ])('refuses %s, and changes nothing', async (_case, body) => {
    await change(jane, { notification_emails: false });

    expect((await change(jane, body)).statusCode).toBe(StatusCodes.BAD_REQUEST);

    expect((await read(jane)).body).toEqual({ notification_emails: false });
  });

  it('refuses a request with no body, and changes nothing', async () => {
    await change(jane, { notification_emails: false });

    const noBody = request(app).patch('/me/preferences').set('Authorization', `Bearer ${jane}`).set('Content-Type', 'application/json');
    // Sent as curl does. Node would add `Content-Length: 0`, and an empty body is read as {}
    const sent = noBody.request() as ClientRequest;
    sent.removeHeader('Content-Length');
    sent.removeHeader('Transfer-Encoding');
    const res = await noBody;

    expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect(res.body.detail).toBe('The request has no body');
    expect((await read(jane)).body).toEqual({ notification_emails: false });
  });

  it("keeps another tab's change, made at the same time", async () => {
    // The other tab's first save, still in its transaction
    const otherTab = (await getDataSource()).createQueryRunner();
    await otherTab.connect();
    await otherTab.startTransaction();
    try {
      await otherTab.query(`INSERT INTO preferences (subject, data) VALUES ('jane@example.com', '{"other_key": "kept"}')`);
      const thisTab = change(jane, { notification_emails: false }).then(res => res);
      await waitForBlockedInsert();
      await otherTab.commitTransaction();

      expect((await thisTab).body).toEqual({ other_key: 'kept', notification_emails: false });
    } finally {
      if (otherTab.isTransactionActive) await otherTab.rollbackTransaction();
      await otherTab.release();
    }
  });

  it('needs a token', async () => {
    expect((await request(app).get('/me/preferences')).statusCode).toBe(StatusCodes.UNAUTHORIZED);
    expect((await request(app).patch('/me/preferences').send({ notification_emails: false })).statusCode).toBe(StatusCodes.UNAUTHORIZED);
  });

  it.each([
    ['a Machine caller', () => getMachineToken('etl')],
    ['a person without an email', () => getUserTokenWithoutEmail('jane-sub')],
  ])('refuses %s', async (_case, getToken) => {
    for (const res of [await read(getToken()), await change(getToken(), { notification_emails: false })]) {
      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(res.body.email_required).toBe(true);
    }
    expect(await rows()).toEqual([]);
  });

  it('refuses a Plugin token', async () => {
    process.env.PLUGIN_TOKEN_SECRET = 'a-plugin-token-secret-of-at-least-32-characters';
    process.env.CORE_PUBLIC_URL = 'https://api.example/api/v1/';
    const mint = await request(app).post('/plugins/zones-plugin/token').set('Authorization', `Bearer ${jane}`);
    expect(mint.statusCode).toBe(StatusCodes.OK);

    // Refused as a Plugin token, not for having no email, which it never carries
    const reading = await read(mint.body.access_token);
    expect(reading.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(reading.body.detail).toBe('This route does not accept a Plugin token');
    const changing = await change(mint.body.access_token, { notification_emails: false });
    expect(changing.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(changing.body.detail).toBe('A Plugin token only reads');
    expect(await rows()).toEqual([]);
  });

  it('works for an admin as for anyone else', async () => {
    const admin = await getSuperAdminToken();

    expect((await change(admin, { notification_emails: false })).body).toEqual({ notification_emails: false });
    expect((await read(jane)).body).toEqual({});
  });
});

const waitForBlockedInsert = async (): Promise<void> => {
  const dataSource = await getDataSource();
  for (let i = 0; i < 100; i++) {
    const blocked: unknown[] = await dataSource.query(
      `SELECT 1 FROM pg_stat_activity
       WHERE query LIKE 'INSERT INTO preferences AS p%' AND cardinality(pg_blocking_pids(pid)) > 0`,
    );
    if (blocked.length > 0) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('The second save never waited for the first');
};
