import { beforeEach, describe, expect, it } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import PreferencesService from '../../src/services/PreferencesService';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { getMachineToken, getSuperAdminToken, getUserToken, getUserTokenWithoutEmail } from '../helper';

const read = (token: string) => request(app).get('/me/preferences').set('Authorization', `Bearer ${token}`);
const change = (token: string, body: object) => request(app).patch('/me/preferences').set('Authorization', `Bearer ${token}`).send(body);

const rows = async () => (await getDataSource()).query(`SELECT subject, data FROM preferences ORDER BY subject`);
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
    const first = await change(jane, { job_role: 'farmer' });
    expect(first.statusCode).toBe(StatusCodes.OK);
    // A key left out is not filled in with its default
    expect(first.body).toEqual({ job_role: 'farmer' });

    const second = await change(jane, { notification_emails: false });
    expect(second.statusCode).toBe(StatusCodes.OK);
    expect(second.body).toEqual({ job_role: 'farmer', notification_emails: false });

    expect((await change(jane, { job_role: 'researcher' })).body).toEqual({ job_role: 'researcher', notification_emails: false });
    expect((await read(jane)).body).toEqual({ job_role: 'researcher', notification_emails: false });
  });

  it('records when they last changed', async () => {
    await change(jane, { job_role: 'farmer' });
    await (await getDataSource()).query(`UPDATE preferences SET created_at = '2026-01-01Z', updated_at = '2026-01-01Z'`);

    await change(jane, { notification_emails: false });

    const [row] = await (
      await getDataSource()
    ).query(`SELECT created_at = '2026-01-01Z' AS kept, updated_at > now() - interval '1 minute' AS moved FROM preferences`);
    expect(row).toEqual({ kept: true, moved: true });
  });

  it("keeps each person's own, under their email", async () => {
    await change(jane, { notification_emails: false });
    await change(joe, { job_role: 'agronomist' });

    expect((await read(jane)).body).toEqual({ notification_emails: false });
    expect((await read(joe)).body).toEqual({ job_role: 'agronomist' });
    expect(await rows()).toEqual([
      { subject: 'jane@example.com', data: { notification_emails: false } },
      { subject: 'joe@example.com', data: { job_role: 'agronomist' } },
    ]);
  });

  it('turns emails off and on again, whichever way the address is written', async () => {
    await change(jane, { notification_emails: false });
    expect(await hasTurnedOffEmails(' JANE@example.com')).toBe(true);
    expect(await hasTurnedOffEmails('joe@example.com')).toBe(false);

    await change(jane, { notification_emails: true });
    expect(await hasTurnedOffEmails('jane@example.com')).toBe(false);
  });

  it('leaves emails on for a person who only gave their job role', async () => {
    await change(jane, { job_role: 'other' });

    expect(await hasTurnedOffEmails('jane@example.com')).toBe(false);
  });

  it.each(['researcher', 'farmer', 'agronomist', 'government', 'private_sector', 'other'])('takes the job role %s', async job_role => {
    const res = await change(jane, { job_role });

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ job_role });
  });

  it('clears the job role with null', async () => {
    await change(jane, { job_role: 'government', notification_emails: false });

    const res = await change(jane, { job_role: null });

    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toEqual({ job_role: null, notification_emails: false });
  });

  it.each([
    ['an unknown key', { language: 'en' }],
    ['an unknown key next to a known one', { notification_emails: true, language: 'en' }],
    ['a switch that is text', { notification_emails: 'false' }],
    ['a switch that is null', { notification_emails: null }],
    ['a job role not on the list', { job_role: 'astronaut' }],
    ['a job role by its label', { job_role: 'Farmer' }],
    ['a list', [{ notification_emails: false }]],
  ])('refuses %s, and changes nothing', async (_case, body) => {
    await change(jane, { job_role: 'farmer' });

    expect((await change(jane, body)).statusCode).toBe(StatusCodes.BAD_REQUEST);

    expect((await read(jane)).body).toEqual({ job_role: 'farmer' });
  });

  it("keeps another tab's change, made at the same time", async () => {
    // The other tab's first save, still in its transaction
    const otherTab = (await getDataSource()).createQueryRunner();
    await otherTab.connect();
    await otherTab.startTransaction();
    try {
      await otherTab.query(`INSERT INTO preferences (subject, data) VALUES ('jane@example.com', '{"job_role": "farmer"}')`);
      const thisTab = change(jane, { notification_emails: false }).then(res => res);
      await waitForBlockedInsert();
      await otherTab.commitTransaction();

      expect((await thisTab).body).toEqual({ job_role: 'farmer', notification_emails: false });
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
