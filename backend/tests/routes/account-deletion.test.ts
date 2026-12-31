import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { randomUUID } from 'crypto';
import fs from 'fs';
import http from 'http';
import { AddressInfo } from 'net';
import path from 'path';
import { StatusCodes } from 'http-status-codes';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { PostgresDriver } from 'typeorm/driver/postgres/PostgresDriver';
import { app } from '../../src/app';
import { DELETED_USER, EVERYONE } from '../../src/constants/constants';
import { generateDownloadPath } from '../../src/jobs/soil-export/storageHelpers';
import { EmailEvent, JobQueues } from '../../src/types/enums';
import { getDataSource } from '../../src/utils/data-source';
import { addDataMapping, addDataset, addFile } from '../../src/utils/mock';
import { PG_BOSS_SCHEMA } from '../../src/utils/pgBossSchema';
import { sleep } from '../../src/utils/utils';
import { getUserToken } from '../helper';

const IDP = 'https://idp.example/realms/soilhive';
const OIDC_ENV = {
  OIDC_JWKS_URL: 'https://idp.example/certs',
  OIDC_AUTHORITY: IDP,
  OIDC_CLIENT_ID: 'soilhive-app',
  OIDC_REDIRECT_URI: 'https://app.example',
  OIDC_POST_LOGOUT_REDIRECT_URI: 'https://app.example',
  OIDC_SILENT_REDIRECT_URI: 'https://app.example',
  OIDC_SCOPE: 'openid email',
};

const JANE = 'jane@example.com';
const JANE_SUB = 'jane-sub';
const JOHN = 'john@example.com';
const ADMIN = 'admin@example.com';

const QUEUES = [
  JobQueues.EXPORT,
  JobQueues.DATA_REQUESTS,
  JobQueues.SOIL_INDEXES,
  JobQueues.REFRESH_DAI_STATS,
  JobQueues.NOTIFICATION_EMAIL,
];

const query = async (sql: string, parameters: unknown[] = []): Promise<any[]> => (await getDataSource()).query(sql, parameters);

const addFilter = async (owner: string, filterHash: string | null = null): Promise<string> => {
  const [{ id }] = await query(`INSERT INTO data_filters (filter, owner, filter_hash) VALUES ('{}', $1, $2) RETURNING id`, [
    owner,
    filterHash,
  ]);
  return id;
};
const filterOf = async (id: string) => (await query(`SELECT owner, filter_hash FROM data_filters WHERE id = $1`, [id]))[0];
/** The owner a Filter gets when its person is deleted: the marker, then a random UUID. */
const FILTER_MARKER = new RegExp(`^${DELETED_USER}-[0-9a-f-]{36}$`);

const addSavedSearch = (owner: string, filterId: string) =>
  query(`INSERT INTO saved_searches (owner, name, filter_id, coverage_filter_id, bbox) VALUES ($1, 'Mine', $2, $2, '[0, 0, 1, 1]')`, [
    owner,
    filterId,
  ]);

const addUserRequest = async (requestedBy: string, filterId: string | null = null): Promise<string> => {
  const [{ id }] = await query(
    `INSERT INTO user_requests (kind, requested_by, message, filter_id) VALUES ('suggestion', $1, 'Hello', $2) RETURNING id`,
    [requestedBy, filterId],
  );
  return id;
};

const addInvite = async (createdBy: string, invite: { recipient?: string; grants?: object; used?: boolean } = {}): Promise<string> => {
  const [{ id }] = await query(
    `INSERT INTO invites (token_hash, grants, recipient, expires_at, used_at, created_by, created_by_privileged)
     VALUES ($1, $2, $3, now() + interval '7 days', $4, $5, false) RETURNING id`,
    [
      randomUUID(),
      JSON.stringify(invite.grants ?? { datasets: { soils: ['preview'] } }),
      invite.recipient ?? null,
      invite.used ? new Date() : null,
      createdBy,
    ],
  );
  return id;
};
const inviteOf = async (id: string) =>
  (await query(`SELECT created_by, deleted_at IS NOT NULL AS withdrawn FROM invites WHERE id = $1`, [id]))[0];

const grantConfig = (subject: string, ...ids: string[]) =>
  query(`INSERT INTO entitlements (id, data) VALUES ($1, $2)`, [
    subject,
    JSON.stringify({ configs: Object.fromEntries(ids.map(id => [id, ['read', 'write']])) }),
  ]);
const addConfig = (id: string, data: object) => query(`INSERT INTO jsonstorage (id, data) VALUES ($1, $2)`, [id, JSON.stringify(data)]);
const configOf = async (id: string) => (await query(`SELECT data FROM jsonstorage WHERE id = $1`, [id]))[0]?.data;

const addDataRequest = (id: string, runRequest: object = {}) =>
  query(
    `INSERT INTO data_requests (id, status, request, message, created_at, completed_at) VALUES ($1, 'failed', $2, 'No', now(), now())`,
    [id, JSON.stringify(runRequest)],
  );
const addSoilIndexRun = (id: string, runRequest: object = {}) =>
  query(
    `INSERT INTO soil_index_runs (run, status, request, message, created_at, completed_at) VALUES ($1, 'failed', $2, 'No', now(), now())`,
    [id, JSON.stringify(runRequest)],
  );

// By id: clearDatabase leaves soil_index_runs alone, so it holds other test files' Runs
const soilIndexRunsLeft = async (...ids: string[]): Promise<string[]> =>
  (await query(`SELECT run FROM soil_index_runs WHERE run = ANY($1::uuid[])`, [ids])).map(({ run }) => run);

const jobOf = async (id: string) => (await query(`SELECT state::text, data FROM ${PG_BOSS_SCHEMA}.job WHERE id = $1`, [id]))[0];

const storedPath = (filePath: string) => path.join(process.env.LOCAL_STORAGE_ROOT_FOLDER!, filePath);
const store = (filePath: string): string => {
  fs.mkdirSync(path.dirname(storedPath(filePath)), { recursive: true });
  fs.writeFileSync(storedPath(filePath), 'content');
  return filePath;
};

it('DELETE /me is a 404 without an identity provider', async () => {
  const res = await request(app)
    .delete('/me')
    .set('Authorization', `Bearer ${getUserToken(JANE_SUB, JANE)}`);
  expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
});

// A fresh app, as in me.test.ts, with the pg-boss it uses. Started without workers, so a job stays as the test left it
describe('DELETE /me in OIDC mode', () => {
  let server: http.Server;
  let fresh: {
    dataSource: typeof import('../../src/utils/data-source');
    pgBoss: typeof import('../../src/services/PgBoss');
    fileService: typeof import('../../src/services/FileService');
    log: typeof import('../../src/utils/logger');
  };

  // An `iat` among the claims replaces the time of issue
  const accessToken = (claims: object = {}, options: jwt.SignOptions = {}) =>
    jwt.sign({ iss: IDP, sub: JANE_SUB, email: JANE, scope: 'openid', ...claims }, process.env.SELF_SIGNING_SECRET!, {
      algorithm: 'HS256',
      header: { kid: 'idp-kid' } as any,
      expiresIn: 3600,
      ...options,
    });
  const deleteMe = (token: string = accessToken()) =>
    request(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
      .delete('/me')
      .set('Authorization', `Bearer ${token}`);

  const addJob = async (queue: JobQueues, data: object, state?: string): Promise<string> => {
    const id = (await fresh.pgBoss.getPgBoss().send(queue, { type: queue, ...data }))!;
    if (state) {
      await query(`UPDATE ${PG_BOSS_SCHEMA}.job SET state = $2 WHERE id = $1`, [id, state]);
    }
    return id;
  };

  beforeAll(async () => {
    Object.assign(process.env, OIDC_ENV);
    jest.resetModules();
    jest.doMock('jwks-rsa', () =>
      jest.fn(() => ({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
        getSigningKey: (_kid: string, cb: Function) => cb(null, { getPublicKey: () => process.env.SELF_SIGNING_SECRET }),
      })),
    );
    const { app: freshApp } = await import('../../src/app');
    fresh = {
      dataSource: await import('../../src/utils/data-source'),
      pgBoss: await import('../../src/services/PgBoss'),
      fileService: await import('../../src/services/FileService'),
      log: await import('../../src/utils/logger'),
    };
    await fresh.pgBoss.getPgBoss().start();
    for (const queue of QUEUES) {
      await fresh.pgBoss.getPgBoss().createQueue(queue);
    }
    server = http.createServer(freshApp);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fresh.pgBoss.getPgBoss().stop({ graceful: false });
    const driver = (await fresh.dataSource.getDataSource()).driver as PostgresDriver;
    while (driver.connectedQueryRunners.length) await sleep(10);
    await fresh.dataSource.destroyDataSource();
  });

  beforeEach(async () => {
    Object.assign(process.env, OIDC_ENV);
    // clearDatabase leaves pg-boss alone
    await query(`DELETE FROM ${PG_BOSS_SCHEMA}.job WHERE name = ANY($1)`, [QUEUES]);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('who may', () => {
    const now = () => Math.floor(Date.now() / 1000);

    it.each([
      ['a super-admin', () => ({ scope: 'openid super-admin' }), 'super_admin_cannot_self_delete'],
      ['a token older than 5 minutes', () => ({ iat: now() - 310 }), 'recent_login_required'],
    ])('refuses %s', async (_case, claims, code) => {
      const filterId = await addFilter(JANE);
      const res = await deleteMe(accessToken(claims()));
      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(res.body[code]).toBe(true);
      expect((await filterOf(filterId)).owner).toBe(JANE);
    });

    it('refuses a token that does not say when it was issued', async () => {
      const res = await deleteMe(accessToken({}, { noTimestamp: true }));
      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(res.body.auth_time_missing).toBe(true);
    });

    it('refuses a Machine caller, and a caller without a token', async () => {
      const machine = accessToken({ sub: 'etl-sub', gty: 'client_credentials', client_id: 'etl' });
      expect((await deleteMe(machine)).statusCode).toBe(StatusCodes.FORBIDDEN);
      const noToken = await request(`http://127.0.0.1:${(server.address() as AddressInfo).port}`).delete('/me');
      expect(noToken.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });

    it('lets a data admin, a token of 4 minutes ago, and a person nothing is kept about', async () => {
      expect((await deleteMe(accessToken({ scope: 'openid data-admin' }))).statusCode).toBe(StatusCodes.NO_CONTENT);
      expect((await deleteMe(accessToken({ iat: now() - 240 }))).statusCode).toBe(StatusCodes.NO_CONTENT);
    });
  });

  // If a new column shows up here, handle it in data-layer/AccountDeletion.ts, then add it to the list
  it('knows every column that names a person', async () => {
    const columns = await query(
      `SELECT c.table_name || '.' || c.column_name AS name
       FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
       WHERE c.table_schema = $1 AND t.table_type = 'BASE TABLE'
         AND (c.column_name LIKE '%\\_by' OR c.column_name IN ('owner', 'subject', 'recipient', 'sub', 'email'))
       ORDER BY 1`,
      [process.env.POSTGRES_SCHEMA],
    );
    expect(columns.map(({ name }) => name).sort()).toEqual(
      [
        'data_filters.owner',
        'data_mappings.created_by',
        'datasets.created_by',
        'datasets.updated_by',
        'files.created_by',
        'files.updated_by',
        'invite_redemptions.subject',
        'invites.created_by',
        'invites.recipient',
        'preferences.subject',
        'raster_filters.created_by',
        'saved_searches.owner',
        'sign_in_emails.email',
        'sign_in_emails.sub',
        'user_request_items.decided_by',
        'user_request_items.requested_by',
        'user_requests.admin_notes_updated_by',
        'user_requests.closed_by',
        'user_requests.requested_by',
      ].sort(),
    );
  });

  it("deletes what is only the person's, and nobody else's", async () => {
    // John gets the same rows, so a query on the wrong column would delete those too
    for (const [subject, sub] of [
      [JANE, JANE_SUB],
      [JOHN, 'john-sub'],
    ] as const) {
      await query(`INSERT INTO sign_in_emails (sub, email) VALUES ($1, $2)`, [sub, subject]);
      await query(`INSERT INTO preferences (subject, data) VALUES ($1, '{"notification_emails": false}')`, [subject]);
      await query(
        `INSERT INTO entitlements (id, data) VALUES ($1, '{"datasets": {"soils": ["preview"]}, "plugins": {"zones": ["read"]}}')`,
        [subject],
      );
      const filterId = await addFilter(subject);
      await addSavedSearch(subject, filterId);
      const requestId = await addUserRequest(subject, filterId);
      const dataset = await addDataset(`asked-by-${sub}`, [0, 0, 1, 1]);
      await query(`INSERT INTO user_request_items (request_id, dataset_id, requested_by) VALUES ($1, $2, $3)`, [
        requestId,
        dataset.id,
        subject,
      ]);
      const inviteId = await addInvite(ADMIN, { recipient: subject });
      await query(`INSERT INTO invite_redemptions (invite_id, subject) VALUES ($1, $2)`, [inviteId, subject]);
    }

    expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

    expect(await query(`SELECT sub, email FROM sign_in_emails`)).toEqual([{ sub: 'john-sub', email: JOHN }]);
    expect(await query(`SELECT subject FROM preferences`)).toEqual([{ subject: JOHN }]);
    expect(await query(`SELECT id FROM entitlements`)).toEqual([{ id: JOHN }]);
    expect(await query(`SELECT owner FROM saved_searches`)).toEqual([{ owner: JOHN }]);
    expect(await query(`SELECT requested_by FROM user_requests`)).toEqual([{ requested_by: JOHN }]);
    expect(await query(`SELECT requested_by FROM user_request_items`)).toEqual([{ requested_by: JOHN }]);
    expect(await query(`SELECT recipient FROM invites`)).toEqual([{ recipient: JOHN }]);
    expect(await query(`SELECT subject FROM invite_redemptions`)).toEqual([{ subject: JOHN }]);

    // A retry, as after a lost answer
    expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);
  });

  it('finds the person by Sign-in email, and by the sub older rows hold', async () => {
    await query(`INSERT INTO sign_in_emails (sub, email) VALUES ($1, $2)`, [JANE_SUB, JANE]);
    const filters = [await addFilter(JANE), await addFilter(JANE_SUB)];

    expect((await deleteMe(accessToken({ email: undefined }))).statusCode).toBe(StatusCodes.NO_CONTENT);

    for (const id of filters) {
      expect((await filterOf(id)).owner).toMatch(FILTER_MARKER);
    }
    expect(await query(`SELECT 1 FROM sign_in_emails`)).toEqual([]);
  });

  it('puts the marker where records others rely on name the person', async () => {
    const dataset = await addDataset('shared-soils', [0, 0, 1, 1]);
    const file = await addFile('shared.csv');
    const mapping = await addDataMapping({ layer: 'shared' });
    const requestId = await addUserRequest(JOHN);
    await query(`UPDATE datasets SET created_by = $1, updated_by = $1, updated_at = '2026-01-01' WHERE id = $2`, [JANE, dataset.id]);
    await query(`UPDATE files SET created_by = $1, updated_by = $2 WHERE id = $3`, [JANE, JOHN, file.id]);
    await query(`UPDATE data_mappings SET created_by = $1 WHERE id = $2`, [JANE_SUB, mapping.id]);
    await query(`UPDATE user_requests SET closed_by = $1, admin_notes_updated_by = $1 WHERE id = $2`, [JANE, requestId]);
    await query(`INSERT INTO user_request_items (request_id, dataset_id, requested_by, decided_by) VALUES ($1, $2, $3, $4)`, [
      requestId,
      dataset.id,
      JOHN,
      JANE,
    ]);

    expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

    expect(await query(`SELECT created_by, updated_by, updated_at::date::text AS updated_at FROM datasets`)).toEqual([
      { created_by: DELETED_USER, updated_by: DELETED_USER, updated_at: '2026-01-01' },
    ]);
    expect(await query(`SELECT created_by, updated_by FROM files`)).toEqual([{ created_by: DELETED_USER, updated_by: JOHN }]);
    expect(await query(`SELECT created_by FROM data_mappings`)).toEqual([{ created_by: DELETED_USER }]);
    expect(await query(`SELECT requested_by, closed_by, admin_notes_updated_by FROM user_requests`)).toEqual([
      { requested_by: JOHN, closed_by: DELETED_USER, admin_notes_updated_by: DELETED_USER },
    ]);
    expect(await query(`SELECT requested_by, decided_by FROM user_request_items`)).toEqual([
      { requested_by: JOHN, decided_by: DELETED_USER },
    ]);
  });

  it('withdraws the pending Invites the person made on config items, and keeps the others without the name', async () => {
    const configs = { configs: { 'plugin:dashboards:dashboards:shared': ['read'] } };
    const pending = await addInvite(JANE, { grants: configs });
    const used = await addInvite(JANE, { grants: configs, used: true });
    const datasetsOnly = await addInvite(JANE);

    expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

    expect(await inviteOf(pending)).toEqual({ created_by: DELETED_USER, withdrawn: true });
    expect(await inviteOf(used)).toEqual({ created_by: DELETED_USER, withdrawn: false });
    expect(await inviteOf(datasetsOnly)).toEqual({ created_by: DELETED_USER, withdrawn: false });
  });

  describe('plugin config items', () => {
    const OWN = 'plugin:dashboards:dashboards:own';
    const SHARED = 'plugin:dashboards:dashboards:shared';
    const PUBLIC = 'plugin:dashboards:dashboards:public';

    it('deletes one nobody else can read, with the Runs attached to it', async () => {
      await grantConfig(JANE, OWN);
      await addConfig(OWN, { title: 'Mine', updated_by: JANE });
      await addDataRequest(randomUUID(), { config_id: OWN });
      const attachedIndex = randomUUID();
      await addSoilIndexRun(attachedIndex, { config_id: OWN });

      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

      expect(await configOf(OWN)).toBeUndefined();
      expect(await query(`SELECT 1 FROM data_requests`)).toEqual([]);
      expect(await soilIndexRunsLeft(attachedIndex)).toEqual([]);
    });

    it('keeps one that someone else, or everyone, can read, without the name', async () => {
      await grantConfig(JANE, SHARED, PUBLIC);
      await grantConfig(JOHN, SHARED);
      await grantConfig(EVERYONE, PUBLIC);
      await addConfig(SHARED, { title: 'Ours', updated_by: 'Jane@Example.com' });
      await addConfig(PUBLIC, { title: 'For all', updated_by: JOHN });

      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

      expect(await configOf(SHARED)).toEqual({ title: 'Ours', updated_by: DELETED_USER });
      expect(await configOf(PUBLIC)).toEqual({ title: 'For all', updated_by: JOHN });
      expect(await query(`SELECT id FROM entitlements ORDER BY id`)).toEqual([{ id: EVERYONE }, { id: JOHN }]);
    });

    it('keeps the Runs a kept one names', async () => {
      const [namedRun, unnamedRun] = [
        await addJob(JobQueues.DATA_REQUESTS, { created_by: JANE }, 'completed'),
        await addJob(JobQueues.DATA_REQUESTS, { created_by: JANE }, 'completed'),
      ];
      const [namedIndex, unnamedIndex] = [
        await addJob(JobQueues.SOIL_INDEXES, { created_by: JANE }, 'completed'),
        await addJob(JobQueues.SOIL_INDEXES, { created_by: JANE }, 'completed'),
      ];
      await addDataRequest(namedRun);
      await addDataRequest(unnamedRun);
      await addSoilIndexRun(namedIndex);
      await addSoilIndexRun(unnamedIndex);
      await grantConfig(JANE, SHARED);
      await grantConfig(JOHN, SHARED);
      await addConfig(SHARED, { widgets: [{ dataRequestId: namedRun }], soilIndexRunId: namedIndex });

      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

      expect(await query(`SELECT id FROM data_requests`)).toEqual([{ id: namedRun }]);
      expect(await soilIndexRunsLeft(namedIndex, unnamedIndex)).toEqual([namedIndex]);
    });
  });

  it('keeps every Filter with its hash, each under a marker of its own and without its name', async () => {
    // One person can have two equal Filters: one under their Subject, an older one under their sub
    const filters = [await addFilter(JANE, 'a-hash'), await addFilter(JANE_SUB, 'a-hash'), await addFilter(JANE, 'b-hash')];
    const johns = await addFilter(JOHN, 'a-hash');
    await query(`UPDATE data_filters SET name = 'farm.shp'`);

    expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

    const kept = await Promise.all(filters.map(filterOf));
    expect(kept.map(({ filter_hash }) => filter_hash)).toEqual(['a-hash', 'a-hash', 'b-hash']);
    for (const { owner } of kept) {
      expect(owner).toMatch(FILTER_MARKER);
    }
    expect(new Set(kept.map(({ owner }) => owner)).size).toBe(3);
    expect(await filterOf(johns)).toEqual({ owner: JOHN, filter_hash: 'a-hash' });
    expect(await query(`SELECT id FROM data_filters WHERE name IS NOT NULL`)).toEqual([{ id: johns }]);
  });

  describe('jobs', () => {
    it("deletes the person's jobs with their Bundles, and only files that are Bundles", async () => {
      const bundle = store(generateDownloadPath(randomUUID()));
      const johnsBundle = store(generateDownloadPath(randomUUID()));
      const planted = store('someone-elses.csv');
      const finished = await addJob(JobQueues.EXPORT, { created_by: JANE, download_path: bundle }, 'completed');
      const withPlantedPath = await addJob(JobQueues.EXPORT, { created_by: JANE, download_path: planted }, 'active');
      const johns = await addJob(JobQueues.EXPORT, { created_by: JOHN, download_path: johnsBundle }, 'completed');

      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

      expect(await jobOf(finished)).toBeUndefined();
      expect(await jobOf(withPlantedPath)).toBeUndefined();
      expect((await jobOf(johns)).state).toBe('completed');
      expect(fs.existsSync(storedPath(bundle))).toBe(false);
      expect(fs.existsSync(storedPath(planted))).toBe(true);
      expect(fs.existsSync(storedPath(johnsBundle))).toBe(true);
    });

    it('takes a job whose row is gone for a cancelled one', async () => {
      const running = await addJob(JobQueues.EXPORT, { created_by: JANE }, 'active');
      expect(await fresh.pgBoss.isJobCancelled(running)).toBe(false);
      await deleteMe();
      expect(await fresh.pgBoss.isJobCancelled(running)).toBe(true);
    });

    it('lets a waiting background job go on without the name', async () => {
      const waiting = await addJob(JobQueues.REFRESH_DAI_STATS, { created_by: JANE, dataset_ids: ['soils'] });
      const finished = await addJob(JobQueues.REFRESH_DAI_STATS, { created_by: JANE }, 'completed');

      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

      expect(await jobOf(waiting)).toEqual({ state: 'created', data: { type: JobQueues.REFRESH_DAI_STATS, dataset_ids: ['soils'] } });
      expect(await jobOf(finished)).toBeUndefined();
    });

    it("deletes the emails about the person's own requests, not those to them as an Admin Recipient", async () => {
      const own = await addJob(JobQueues.NOTIFICATION_EMAIL, { event: EmailEvent.USER_REQUEST_CLOSED, to: JANE });
      const asAdmin = await addJob(JobQueues.NOTIFICATION_EMAIL, { event: EmailEvent.LOAD_FINISHED, to: JANE });
      const johns = await addJob(JobQueues.NOTIFICATION_EMAIL, { event: EmailEvent.USER_REQUEST_CLOSED, to: JOHN });

      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);

      expect(await jobOf(own)).toBeUndefined();
      expect(await jobOf(asAdmin)).toBeDefined();
      expect(await jobOf(johns)).toBeDefined();
    });
  });

  describe('when it cannot finish', () => {
    it('gives a 503 when the time is up, leaves the data as it was, and a retry deletes it', async () => {
      const filterId = await addFilter(JANE);
      await query(`INSERT INTO preferences (subject) VALUES ($1)`, [JANE]);
      await addSavedSearch(JANE, filterId);
      const running = await addJob(JobQueues.EXPORT, { created_by: JANE }, 'active');
      const warn = jest.spyOn(fresh.log.log, 'warn');
      const blocker = (await getDataSource()).createQueryRunner();
      await blocker.startTransaction();
      try {
        await blocker.query(`SELECT 1 FROM data_filters WHERE id = $1 FOR UPDATE`, [filterId]);
        process.env.ACCOUNT_DELETION_TIMEOUT_MS = '1500';

        const res = await deleteMe();

        expect(res.statusCode).toBe(StatusCodes.SERVICE_UNAVAILABLE);
        expect(res.body.account_deletion_incomplete).toBe(true);
      } finally {
        await blocker.rollbackTransaction();
        await blocker.release();
      }
      expect(warn).toHaveBeenCalledWith(
        'Account not deleted',
        expect.objectContaining({ stopped_at: 'filters', saved_searches_ms: expect.any(Number), filters_ms: expect.any(Number) }),
      );
      expect((await filterOf(filterId)).owner).toBe(JANE);
      expect(await query(`SELECT 1 FROM saved_searches`)).toHaveLength(1);
      expect(await query(`SELECT 1 FROM preferences`)).toHaveLength(1);
      expect((await jobOf(running)).state).toBe('cancelled');

      delete process.env.ACCOUNT_DELETION_TIMEOUT_MS;
      expect((await deleteMe()).statusCode).toBe(StatusCodes.NO_CONTENT);
      expect((await filterOf(filterId)).owner).toMatch(FILTER_MARKER);
      expect(await jobOf(running)).toBeUndefined();
    });

    it('gives a 503 when storage fails, and keeps the jobs that say where the Bundles are', async () => {
      const exportJob = await addJob(
        JobQueues.EXPORT,
        { created_by: JANE, download_path: generateDownloadPath(randomUUID()) },
        'completed',
      );
      const deleteFile = jest.fn<() => Promise<void>>().mockRejectedValue(new Error('storage is down'));
      jest.spyOn(fresh.fileService.default, 'getStorageEngine').mockReturnValue({ deleteFile } as any);

      const res = await deleteMe();

      expect(res.statusCode).toBe(StatusCodes.SERVICE_UNAVAILABLE);
      expect(res.body.account_deletion_incomplete).toBe(true);
      expect(await jobOf(exportJob)).toBeDefined();
    });
  });

  it('logs counts and step times, never who it was', async () => {
    await addFilter(JANE);
    const info = jest.spyOn(fresh.log.log, 'info');

    await deleteMe();

    const [entry] = info.mock.calls.filter(([message]) => message === 'Account deleted');
    expect(entry![1]).toMatchObject({ filters_anonymized: 1, jobs: 0, filters_ms: expect.any(Number), jobs_ms: expect.any(Number) });
    expect(JSON.stringify(entry)).not.toContain('jane');
  });
});
