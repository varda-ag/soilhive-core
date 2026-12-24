import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import DatasetEntity from '../../src/entities/Dataset';
import { RequestData } from '../../src/interfaces/RequestData';
import UserRequestService from '../../src/services/UserRequestService';
import { IngestionStatus } from '../../src/types/data';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { addDataset } from '../../src/utils/mock';
import { THEME_CONFIG_ID } from '../../src/constants/constants';
import {
  getDataAdminToken,
  getMachineToken,
  getSuperAdminToken,
  getUserToken,
  getUserTokenWithoutEmail,
  onTransactionEnd,
} from '../helper';

const JANE = 'jane@example.com';

const ABOUT_REQUESTER = { message: 'For my thesis', requester_name: 'Jane Doe', country: 'NL', organisation: 'Wageningen University' };

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const allowAccessRequests = async (dataset: DatasetEntity, allow: boolean) =>
  (await getEntityManager()).getRepository(DatasetEntity).update({ id: dataset.id }, { allow_access_requests: allow });

const addPrivateDataset = async (name: string): Promise<DatasetEntity> => {
  const dataset = await addDataset(name, [0, 0, 1, 1]);
  await (await getEntityManager()).getRepository(DatasetEntity).update({ id: dataset.id }, { visibility: 'private' });
  await allowAccessRequests(dataset, true);
  return dataset;
};

const datasetGrantsOf = async (subject: string) => {
  const [row] = await (await getEntityManager()).query(`SELECT data->'datasets' AS datasets FROM entitlements WHERE id = $1`, [subject]);
  return row?.datasets;
};

const turnOn = async (switches: Record<string, boolean>) =>
  (await getEntityManager()).getRepository('JsonStorage').save({ id: THEME_CONFIG_ID, data: { userRequests: switches } });

const ALL_ON = { moreData: true, wrongData: true, suggestion: true };

describe('Access Requests', () => {
  let adminToken: string;
  let janeToken: string;
  let a: DatasetEntity;
  let b: DatasetEntity;

  beforeAll(async () => {
    adminToken = await getSuperAdminToken();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(async () => {
    janeToken = getUserToken('jane-sub', JANE);
    a = await addPrivateDataset('Alpha');
    b = await addPrivateDataset('Bravo');
  });

  const ask = (token: string, body: object) =>
    request(app)
      .post('/user-requests')
      .set(auth(token))
      .send({ kind: 'access', ...ABOUT_REQUESTER, ...body });
  const askForBoth = () => ask(janeToken, { datasets: [a.slug, b.slug], capabilities: ['preview', 'download'] });
  const decide = (id: string, decisions: object[]) =>
    request(app).post(`/user-requests/${id}/decisions`).set(auth(adminToken)).send({ decisions });

  describe('asking', () => {
    it('records one pending request covering every Dataset', async () => {
      const res = await askForBoth();

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body).toMatchObject({
        kind: 'access',
        requested_by: JANE,
        capabilities: ['download', 'preview'],
        message: 'For my thesis',
        status: 'pending',
        items: [
          { dataset: { slug: a.slug, name: 'Alpha' }, status: 'pending', granted: null },
          { dataset: { slug: b.slug, name: 'Bravo' }, status: 'pending', granted: null },
        ],
      });
      expect(res.body.items[0].decided_by).toBeUndefined();
    });

    it('returns what the requester said about themselves, to them and to admins', async () => {
      const { id } = (
        await ask(janeToken, {
          datasets: [a.slug],
          capabilities: ['preview'],
          requester_name: ' Jane Doe ',
          organisation_website: 'wur.nl',
        })
      ).body;

      const about = { id, ...ABOUT_REQUESTER, organisation_website: 'https://wur.nl/' };
      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body[0]).toMatchObject(about);
      const admin = await request(app).get('/user-requests').set(auth(adminToken)).expect(StatusCodes.OK);
      expect(admin.body[0]).toMatchObject(about);
    });

    it.each([
      ['wur.nl', 'https://wur.nl/'],
      ['http://example.org/team', 'http://example.org/team'],
      ['HTTPS://Example.org', 'https://example.org/'],
      ['  ', null],
    ])('stores the website %p as %p', async (given, stored) => {
      const res = await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'], organisation_website: given });
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body.organisation_website).toBe(stored);
    });

    it.each([
      ['no requester_name', { requester_name: undefined }],
      ['a blank requester_name', { requester_name: '  ' }],
      ['no country', { country: undefined }],
      ['a 3-letter country code', { country: 'NLD' }],
      ['a code that is no country', { country: 'EU' }],
      ['no organisation', { organisation: undefined }],
      ['no message', { message: undefined }],
      ['a blank message', { message: ' ' }],
      ['a script as the website', { organisation_website: 'javascript:alert(1)' }],
      ['a website with no dot', { organisation_website: 'localhost' }],
      ['a website of another scheme', { organisation_website: 'ftp://example.org' }],
    ])('refuses %s', async (_label, details) => {
      const res = await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'], ...details });
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('refuses a public Dataset, an unknown or unpublished one, and an admin', async () => {
      const open = await addDataset('Open', [0, 0, 1, 1]);
      expect((await ask(janeToken, { datasets: [open.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect((await ask(janeToken, { datasets: ['no-such-dataset'], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.NOT_FOUND);
      expect((await ask(adminToken, { datasets: [a.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.BAD_REQUEST);

      // Private and taking requests, but an unpublished Dataset reads as an unknown one (docs/adr/0057)
      await (await getEntityManager()).getRepository(DatasetEntity).update({ id: b.id }, { status: IngestionStatus.LOADED });
      expect((await ask(janeToken, { datasets: [b.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('refuses asking for what the requester already holds, but not for more', async () => {
      await request(app)
        .put(`/datasets/${a.slug}/entitlements`)
        .set(auth(adminToken))
        .send({ [JANE]: ['preview'] })
        .expect(StatusCodes.OK);

      expect((await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect((await ask(janeToken, { datasets: [a.slug], capabilities: ['preview', 'download'] })).statusCode).toBe(StatusCodes.CREATED);
    });

    it('allows one pending request per Dataset, pointing to it', async () => {
      const first = (await askForBoth()).body;

      const again = await ask(janeToken, { datasets: [b.slug], capabilities: ['preview'] });
      expect(again.statusCode).toBe(StatusCodes.CONFLICT);
      expect(again.body.pending_request_id).toBe(first.id);

      await request(app).delete(`/user-requests/${first.id}`).set(auth(janeToken)).expect(StatusCodes.NO_CONTENT);
      expect((await ask(janeToken, { datasets: [b.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.CREATED);
    });

    it('refuses a Dataset that takes no access requests', async () => {
      await allowAccessRequests(a, false);

      const refused = await ask(janeToken, { datasets: [a.slug, b.slug], capabilities: ['preview'] });
      expect(refused.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(refused.body.detail).toContain("doesn't take access requests");
      expect((await ask(janeToken, { datasets: [b.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.CREATED);
    });

    it('refuses a token without email and a Machine caller', async () => {
      for (const caller of [getUserTokenWithoutEmail('jane-sub'), getMachineToken('robot')]) {
        const refused = await ask(caller, { datasets: [a.slug], capabilities: ['preview'] });
        expect(refused.statusCode).toBe(StatusCodes.FORBIDDEN);
        expect(refused.body.email_required).toBe(true);
      }
      const admin = await request(app).get('/user-requests').set(auth(adminToken)).expect(StatusCodes.OK);
      expect(admin.body).toEqual([]);
    });
  });

  describe('deciding', () => {
    it('grants an approval to the requester, shows a denial reason, and lets her ask again', async () => {
      const { id } = (await askForBoth()).body;

      const res = await decide(id, [
        { dataset: a.slug, approve: true, capabilities: ['preview'] },
        { dataset: b.slug, approve: false, reason: 'Under embargo until 2027' },
      ]);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.status).toBe('finished');
      expect(res.body.items[0]).toMatchObject({ status: 'approved', granted: ['preview'], decided_by: 'super-admin@localhost' });

      expect(await datasetGrantsOf(JANE)).toEqual({ [a.slug]: ['preview'] });
      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body[0].items[1]).toMatchObject({ status: 'denied', reason: 'Under embargo until 2027' });
      expect(mine.body[0].items[1].decided_by).toBeUndefined();

      expect((await ask(janeToken, { datasets: [b.slug], capabilities: ['preview'] })).statusCode).toBe(StatusCodes.CREATED);
    });

    it("keeps the admin's message on an approval too, and shows it to the requester", async () => {
      const { id } = (await askForBoth()).body;

      const res = await decide(id, [
        { dataset: a.slug, approve: true, reason: '  Granted for your thesis  ' },
        { dataset: b.slug, approve: true, reason: ' ' },
      ]);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.items.map((item: { reason: string | null }) => item.reason)).toEqual(['Granted for your thesis', null]);

      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body[0].items[0]).toMatchObject({ status: 'approved', reason: 'Granted for your thesis' });
      expect(mine.body[0].items[1]).toMatchObject({ status: 'approved', reason: null });
    });

    it('still approves a pending request after its Dataset stops taking new ones', async () => {
      const { id } = (await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).body;
      await allowAccessRequests(a, false);

      await decide(id, [{ dataset: a.slug, approve: true }]).expect(StatusCodes.OK);
      expect(await datasetGrantsOf(JANE)).toEqual({ [a.slug]: ['preview'] });
    });

    it('lets each Dataset be decided once', async () => {
      const { id } = (await askForBoth()).body;
      await decide(id, [{ dataset: a.slug, approve: false }]).expect(StatusCodes.OK);

      expect((await decide(id, [{ dataset: a.slug, approve: true }])).statusCode).toBe(StatusCodes.CONFLICT);
      expect(await datasetGrantsOf(JANE)).toBeUndefined();
    });

    it('refuses granting more than was asked for', async () => {
      const { id } = (await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).body;
      expect((await decide(id, [{ dataset: a.slug, approve: true, capabilities: ['download'] }])).statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('lists pending requests for admins only, oldest first', async () => {
      const first = (await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).body;
      const second = (await ask(getUserToken('joe-sub', 'joe@example.com'), { datasets: [a.slug], capabilities: ['preview'] })).body;
      await decide(first.id, [{ dataset: a.slug, approve: true }]).expect(StatusCodes.OK);

      const pending = await request(app).get('/user-requests').set(auth(adminToken)).expect(StatusCodes.OK);
      expect(pending.body.map((item: { id: string }) => item.id)).toEqual([second.id]);
      expect((await request(app).get('/user-requests').set(auth(janeToken))).statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    // Each write is held back until the dropped request is being rolled back: sent then, it could be saved on its own
    it.each([
      ['the approval', 'UPDATE user_request_items'],
      ['the grant', 'INSERT INTO "entitlements"'],
    ])('saves nothing of a decision whose connection drops before %s is written', async (_label, heldBack) => {
      const { id } = (await askForBoth()).body;
      const dataSource = await getDataSource();
      const query = dataSource.query.bind(dataSource);
      const decision = decide(id, [{ dataset: a.slug, approve: true }]);
      const late = new Promise((resolve, reject) => {
        jest.spyOn(dataSource, 'query').mockImplementation(async (sql, parameters, queryRunner) => {
          if (queryRunner && sql.includes(heldBack)) {
            const rollingBack = new Promise<void>(rollback => onTransactionEnd(queryRunner, 'ROLLBACK', 'sent', rollback));
            decision.abort();
            await rollingBack;
            const result = query(sql, parameters, queryRunner);
            result.then(resolve, reject);
            return result;
          }
          return query(sql, parameters, queryRunner);
        });
      });
      decision.catch(() => {});

      const outcome = await late.catch(error => error);
      const [request] = await query('SELECT status FROM user_requests WHERE id = $1', [id]);
      expect(request.status).toBe('pending');
      const items = await query('SELECT DISTINCT status FROM user_request_items WHERE request_id = $1', [id]);
      expect(items).toEqual([{ status: 'pending' }]);
      expect(await datasetGrantsOf(JANE)).toBeUndefined();
      expect(String(outcome)).toMatch(/Query refused/);
    });

    describe('a Dataset changed since the request', () => {
      const archive = async (dataset: DatasetEntity) =>
        (await getEntityManager()).getRepository(DatasetEntity).softDelete({ id: dataset.id });
      const update = (changes: Partial<DatasetEntity>) => async (dataset: DatasetEntity) =>
        (await getEntityManager()).getRepository(DatasetEntity).update({ id: dataset.id }, changes);
      const statusOf = async (requestId: string, dataset: DatasetEntity) => {
        const [item] = await (
          await getEntityManager()
        ).query(`SELECT status FROM user_request_items WHERE request_id = $1 AND dataset_id = $2`, [requestId, dataset.id]);
        return item.status;
      };

      it.each([
        ['archived', archive],
        ['made public', update({ visibility: 'public' })],
        ['no longer published', update({ status: IngestionStatus.LOADED })],
      ])('refuses to approve one %s, leaving it pending, but lets it be denied', async (_label, change) => {
        const { id } = (await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).body;
        await change(a);

        expect((await decide(id, [{ dataset: a.slug, approve: true }])).statusCode).toBe(StatusCodes.CONFLICT);
        expect(await datasetGrantsOf(JANE)).toBeUndefined();
        expect(await statusOf(id, a)).toBe('pending');

        await decide(id, [{ dataset: a.slug, approve: false, reason: 'No longer offered' }]).expect(StatusCodes.OK);
        expect(await statusOf(id, a)).toBe('denied');
      });

      it('rolls back the other decisions sent with a refused approval', async () => {
        const { id } = (await askForBoth()).body;
        await archive(b);

        const res = await decide(id, [
          { dataset: a.slug, approve: true },
          { dataset: b.slug, approve: true },
        ]);

        expect(res.statusCode).toBe(StatusCodes.CONFLICT);
        expect(await datasetGrantsOf(JANE)).toBeUndefined();
        expect(await statusOf(id, a)).toBe('pending');
      });

      it("shows admins each Dataset's state, and the requester none of it", async () => {
        await askForBoth().expect(StatusCodes.CREATED);
        await archive(b);

        const pending = await request(app).get('/user-requests').set(auth(adminToken)).expect(StatusCodes.OK);
        expect(pending.body[0].items.map((item: { dataset: object }) => item.dataset)).toEqual([
          { slug: a.slug, name: 'Alpha', visibility: 'private', published: true, archived: false },
          { slug: b.slug, name: 'Bravo', visibility: 'private', published: true, archived: true },
        ]);
        const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
        expect(mine.body[0].items[1].dataset).toEqual({ slug: b.slug, name: 'Bravo' });
      });
    });
  });

  describe('withdrawing', () => {
    it('withdraws what is still pending, only for the requester', async () => {
      const { id } = (await askForBoth()).body;
      await decide(id, [{ dataset: a.slug, approve: true }]).expect(StatusCodes.OK);

      expect(
        (
          await request(app)
            .delete(`/user-requests/${id}`)
            .set(auth(getUserToken('joe-sub', 'joe@example.com')))
        ).statusCode,
      ).toBe(StatusCodes.NOT_FOUND);
      await request(app).delete(`/user-requests/${id}`).set(auth(janeToken)).expect(StatusCodes.NO_CONTENT);

      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body[0].items.map((item: { status: string }) => item.status)).toEqual(['approved', 'withdrawn']);
      expect(mine.body[0].status).toBe('finished');
      expect((await request(app).delete(`/user-requests/${id}`).set(auth(janeToken))).statusCode).toBe(StatusCodes.CONFLICT);
    });
  });

  describe('a Purge', () => {
    const purge = async (dataset: DatasetEntity) =>
      new UserRequestService().dropDataset({ entityManager: await getEntityManager(), entitlements: {} } as RequestData, dataset.id);

    it('removes the Dataset from pending requests and ends one left with nothing', async () => {
      const only = (await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).body;
      const both = (await ask(getUserToken('joe-sub', 'joe@example.com'), { datasets: [a.slug, b.slug], capabilities: ['preview'] })).body;

      await purge(a);

      const manager = await getEntityManager();
      expect(await manager.query(`SELECT id FROM user_requests WHERE id = $1`, [only.id])).toEqual([]);
      const left: { dataset_id: string }[] = await manager.query(`SELECT dataset_id FROM user_request_items WHERE request_id = $1`, [
        both.id,
      ]);
      expect(left.map(row => row.dataset_id)).toEqual([b.id]);
    });

    it('finishes a request whose other Datasets are all decided', async () => {
      const { id } = (await askForBoth()).body;
      await decide(id, [{ dataset: b.slug, approve: true }]).expect(StatusCodes.OK);

      await purge(a);

      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body[0]).toMatchObject({ status: 'finished', items: [{ dataset: { slug: b.slug }, status: 'approved' }] });
    });

    it('leaves the other kinds alone, pending ones included', async () => {
      await turnOn(ALL_ON);
      await request(app)
        .put(`/datasets/${a.slug}/entitlements`)
        .set(auth(adminToken))
        .send({ [JANE]: ['preview'] })
        .expect(StatusCodes.OK);
      const { id } = (
        await request(app)
          .post('/user-requests')
          .set(auth(janeToken))
          .send({ kind: 'wrong_data', datasets: [a.slug], message: 'pH above 14' })
          .expect(StatusCodes.CREATED)
      ).body;

      await purge(a);

      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body.find((one: { id: string }) => one.id === id)).toMatchObject({
        status: 'pending',
        items: [{ dataset: { slug: a.slug }, status: null }],
      });
    });

    it('keeps decided ones as history', async () => {
      const { id } = (await ask(janeToken, { datasets: [a.slug], capabilities: ['preview'] })).body;
      await decide(id, [{ dataset: a.slug, approve: true }]).expect(StatusCodes.OK);

      await purge(a);

      const mine = await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK);
      expect(mine.body[0].items[0]).toMatchObject({ dataset: { slug: a.slug }, status: 'approved' });
    });
  });
});

describe('User Requests of the other kinds', () => {
  let adminToken: string;
  let janeToken: string;
  let open: DatasetEntity;
  let secret: DatasetEntity;

  beforeAll(async () => {
    adminToken = await getSuperAdminToken();
  });

  beforeEach(async () => {
    janeToken = getUserToken('jane-sub', JANE);
    open = await addDataset('Open', [0, 0, 1, 1]);
    secret = await addPrivateDataset('Secret');
    await turnOn(ALL_ON);
  });

  // A request for more data needs its place and what it asks for, which `undefined` leaves out
  const MORE_DATA = { location_name: 'Gelderland', requested_data: 'Clay content' };
  const send = (body: { kind: string; [field: string]: unknown }, token = janeToken) =>
    request(app)
      .post('/user-requests')
      .set(auth(token))
      .send({ message: 'Please look at this', ...(body.kind === 'more_data' ? MORE_DATA : {}), ...body });
  const close = (id: string, body: object = {}) => request(app).post(`/user-requests/${id}/close`).set(auth(adminToken)).send(body);
  const mine = async () => (await request(app).get('/user-requests/mine').set(auth(janeToken)).expect(StatusCodes.OK)).body;

  it.each([
    ['more_data', 'moreData'],
    ['wrong_data', 'wrongData'],
    ['suggestion', 'suggestion'],
  ])('takes %s only while the theme config turns it on', async (kind, key) => {
    const body = { kind, ...(kind === 'wrong_data' ? { datasets: [open.slug] } : {}) };
    await turnOn({ ...ALL_ON, [key]: false });
    const refused = await send(body);
    expect(refused.statusCode).toBe(StatusCodes.BAD_REQUEST);

    await turnOn({ [key]: true });
    expect((await send(body)).statusCode).toBe(StatusCodes.CREATED);
  });

  it('records a wrong data report with no decision per Dataset and no requester details', async () => {
    const res = await send({ kind: 'wrong_data', datasets: [open.slug] });

    expect(res.statusCode).toBe(StatusCodes.CREATED);
    expect(res.body).toMatchObject({
      kind: 'wrong_data',
      capabilities: null,
      message: 'Please look at this',
      requester_name: null,
      country: null,
      organisation: null,
      status: 'pending',
      reason: null,
      items: [{ dataset: { slug: open.slug, name: 'Open' }, status: null, granted: null }],
    });
    expect(res.body.admin_notes).toBeUndefined();
  });

  it('names only Datasets the requester can read on a wrong data report, and at least one', async () => {
    expect((await send({ kind: 'wrong_data', datasets: [secret.slug] })).statusCode).toBe(StatusCodes.FORBIDDEN);
    expect((await send({ kind: 'wrong_data', datasets: ['no-such-dataset'] })).statusCode).toBe(StatusCodes.NOT_FOUND);
    expect((await send({ kind: 'wrong_data' })).statusCode).toBe(StatusCodes.BAD_REQUEST);

    await request(app)
      .put(`/datasets/${secret.slug}/entitlements`)
      .set(auth(adminToken))
      .send({ [JANE]: ['preview'] })
      .expect(StatusCodes.OK);
    expect((await send({ kind: 'wrong_data', datasets: [secret.slug] })).statusCode).toBe(StatusCodes.CREATED);
  });

  it('takes a wrong data report from someone who may only download the Dataset, but not more data', async () => {
    await request(app)
      .put(`/datasets/${secret.slug}/entitlements`)
      .set(auth(adminToken))
      .send({ [JANE]: ['download'] })
      .expect(StatusCodes.OK);

    expect((await send({ kind: 'wrong_data', datasets: [secret.slug] })).statusCode).toBe(StatusCodes.CREATED);
    expect((await send({ kind: 'more_data', datasets: [secret.slug] })).statusCode).toBe(StatusCodes.FORBIDDEN);
  });

  it('takes more data with or without Datasets, and a suggestion with none', async () => {
    expect((await send({ kind: 'more_data' })).statusCode).toBe(StatusCodes.CREATED);
    expect((await send({ kind: 'more_data', datasets: [open.slug] })).statusCode).toBe(StatusCodes.CREATED);
    expect((await send({ kind: 'suggestion' })).statusCode).toBe(StatusCodes.CREATED);
    expect((await send({ kind: 'suggestion', datasets: [open.slug] })).statusCode).toBe(StatusCodes.BAD_REQUEST);
  });

  describe('a request for more data', () => {
    const SQUARE = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    };
    const postFilter = async (token: string, parameters: object = {}): Promise<string> =>
      (
        await request(app)
          .post('/data-filters')
          .set(auth(token))
          .send({ geometries: [SQUARE], parameters })
          .expect(StatusCodes.CREATED)
      ).body.id;

    it("names its place and may carry anyone's Filters, all shown to the requester and to admins", async () => {
      const joe = getUserToken('joe-sub', 'joe@example.com');
      const [joesFilter, joesCoverageFilter] = [await postFilter(joe), await postFilter(joe, { soil_properties: ['ph'] })];
      const stored = { location_name: 'My polygon', filter_id: joesFilter, coverage_filter_id: joesCoverageFilter };

      const res = await send({ kind: 'more_data', ...stored, location_name: '  My polygon  ' });
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body).toMatchObject(stored);
      expect((await mine())[0]).toMatchObject(stored);
      const [forAdmins] = (await request(app).get('/user-requests?kind=more_data').set(auth(adminToken)).expect(StatusCodes.OK)).body;
      expect(forAdmins).toMatchObject(stored);

      expect((await send({ kind: 'more_data' })).body).toMatchObject({
        location_name: 'Gelderland',
        filter_id: null,
        coverage_filter_id: null,
      });
    });

    it('keeps what it asks for apart from its message, which is optional', async () => {
      const res = await send({ kind: 'more_data', requested_data: '  Clay content  ', message: ' Why: for my farm ' });
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body).toMatchObject({ requested_data: 'Clay content', message: 'Why: for my farm' });

      const withoutWhyIds: string[] = [];
      for (const message of [undefined, '', '  ']) {
        const withoutWhy = await send({ kind: 'more_data', message });
        expect(withoutWhy.statusCode).toBe(StatusCodes.CREATED);
        expect(withoutWhy.body).toMatchObject({ requested_data: 'Clay content', message: null });
        withoutWhyIds.push(withoutWhy.body.id);
      }
      // By id: requests sent in one test can share a created_at, so the list's order says nothing
      const forAdmins: { id: string }[] = (
        await request(app).get('/user-requests?kind=more_data').set(auth(adminToken)).expect(StatusCodes.OK)
      ).body;
      expect(forAdmins.find(one => one.id === res.body.id)).toMatchObject({ requested_data: 'Clay content', message: 'Why: for my farm' });
      expect(forAdmins.find(one => one.id === withoutWhyIds[0])).toMatchObject({ requested_data: 'Clay content', message: null });
      expect((await send({ kind: 'suggestion' })).body.requested_data).toBeNull();
    });

    it('takes a coverage Filter only beside its Filter', async () => {
      const [filterId, coverageFilterId] = [await postFilter(janeToken), await postFilter(janeToken, { soil_properties: ['ph'] })];

      const alone = await send({ kind: 'more_data', coverage_filter_id: coverageFilterId });
      expect(alone.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(alone.body.detail).toContain('only with filter_id');
      expect((await send({ kind: 'more_data', filter_id: filterId })).body.coverage_filter_id).toBeNull();
    });

    it.each([
      ['no place', { location_name: undefined }, StatusCodes.BAD_REQUEST],
      ['a blank place', { location_name: ' ' }, StatusCodes.BAD_REQUEST],
      ['a place over 200 characters', { location_name: 'x'.repeat(201) }, StatusCodes.BAD_REQUEST],
      ['no requested data', { requested_data: undefined }, StatusCodes.BAD_REQUEST],
      ['blank requested data', { requested_data: ' ' }, StatusCodes.BAD_REQUEST],
      ['requested data over 1000 characters', { requested_data: 'x'.repeat(1001) }, StatusCodes.BAD_REQUEST],
      ['a Filter id that is no uuid', { filter_id: 'my-filter' }, StatusCodes.BAD_REQUEST],
      ['an unknown Filter', { filter_id: '0190a000-0000-7000-8000-000000000000' }, StatusCodes.NOT_FOUND],
    ])('is refused with %s', async (_label, body, status) => {
      expect((await send({ kind: 'more_data', ...body })).statusCode).toBe(status);
    });

    it('is refused with an unknown coverage Filter', async () => {
      const filterId = await postFilter(janeToken);
      const res = await send({ kind: 'more_data', filter_id: filterId, coverage_filter_id: '0190a000-0000-7000-8000-000000000000' });
      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('is the only kind that names requested data, a place or a Filter', async () => {
      const filterId = await postFilter(janeToken);
      const access = { datasets: [secret.slug], capabilities: ['preview'], requester_name: 'Jane', country: 'NL', organisation: 'WUR' };
      const extras = [
        { requested_data: 'Clay content' },
        { location_name: 'Gelderland' },
        { filter_id: filterId },
        { filter_id: filterId, coverage_filter_id: filterId },
      ];

      for (const extra of extras) {
        for (const body of [{ kind: 'suggestion' }, { kind: 'wrong_data', datasets: [open.slug] }, { kind: 'access', ...access }]) {
          const refused = await send({ ...body, ...extra });
          expect(refused.statusCode).toBe(StatusCodes.BAD_REQUEST);
          expect(refused.body.detail).toContain('Only a request for more data');
        }
      }
    });

    it('keeps its Filters from being deleted while it lasts', async () => {
      const [filterId, coverageFilterId] = [await postFilter(janeToken), await postFilter(janeToken, { soil_properties: ['ph'] })];
      await send({ kind: 'more_data', filter_id: filterId, coverage_filter_id: coverageFilterId }).expect(StatusCodes.CREATED);

      const manager = await getEntityManager();
      await expect(manager.query(`DELETE FROM data_filters WHERE id = $1`, [filterId])).rejects.toThrow(
        /FK_user_requests_filter_id_data_filters_id/,
      );
      await expect(manager.query(`DELETE FROM data_filters WHERE id = $1`, [coverageFilterId])).rejects.toThrow(
        /FK_user_requests_coverage_filter_id_data_filters_id/,
      );
    });
  });

  it.each([
    ['capabilities', { capabilities: ['preview'] }],
    ['no message', { message: undefined }],
    ['a blank message', { message: ' ' }],
    ['a code that is no country', { country: 'EU' }],
  ])('refuses %s on the other kinds', async (_label, body) => {
    expect((await send({ kind: 'suggestion', ...body })).statusCode).toBe(StatusCodes.BAD_REQUEST);
  });

  it('keeps requester details given on the other kinds, blank ones as null', async () => {
    const res = await send({
      kind: 'suggestion',
      requester_name: ' Jane Doe ',
      country: 'NL',
      organisation: ' ',
      organisation_website: 'wur.nl',
    });

    expect(res.body).toMatchObject({
      requester_name: 'Jane Doe',
      country: 'NL',
      organisation: null,
      organisation_website: 'https://wur.nl/',
    });
  });

  it('refuses a token without email and a Machine caller', async () => {
    for (const caller of [getUserTokenWithoutEmail('jane-sub'), getMachineToken('robot')]) {
      const refused = await send({ kind: 'suggestion' }, caller);
      expect(refused.statusCode).toBe(StatusCodes.FORBIDDEN);
      expect(refused.body.email_required).toBe(true);
    }
  });

  it('takes 10 pending requests of each kind per Subject', async () => {
    for (let i = 0; i < 10; i++) {
      await send({ kind: 'suggestion' }).expect(StatusCodes.CREATED);
    }
    expect((await send({ kind: 'suggestion' })).statusCode).toBe(StatusCodes.TOO_MANY_REQUESTS);
    expect((await send({ kind: 'more_data' })).statusCode).toBe(StatusCodes.CREATED);
    expect((await send({ kind: 'suggestion' }, getUserToken('joe-sub', 'joe@example.com'))).statusCode).toBe(StatusCodes.CREATED);

    const suggestion = (await mine()).find((one: { kind: string }) => one.kind === 'suggestion');
    await close(suggestion.id).expect(StatusCodes.OK);
    expect((await send({ kind: 'suggestion' })).statusCode).toBe(StatusCodes.CREATED);
  });

  describe('the limit of 20 requests in 24 hours', () => {
    const addWithdrawn = async (count: number) =>
      (await getEntityManager()).query(
        `INSERT INTO user_requests (kind, requested_by, status) SELECT 'suggestion', $1, 'withdrawn' FROM generate_series(1, $2::int)`,
        [JANE, count],
      );

    it('counts withdrawn requests, over every kind, per Subject', async () => {
      await addWithdrawn(19);
      const { id } = (await send({ kind: 'suggestion' }).expect(StatusCodes.CREATED)).body;
      await request(app).delete(`/user-requests/${id}`).set(auth(janeToken)).expect(StatusCodes.NO_CONTENT);

      const access = { kind: 'access', datasets: [secret.slug], capabilities: ['preview'], ...ABOUT_REQUESTER };
      for (const body of [{ kind: 'suggestion' }, { kind: 'more_data' }, access]) {
        const refused = await send(body);
        expect(refused.statusCode).toBe(StatusCodes.TOO_MANY_REQUESTS);
        expect(refused.body.detail).toContain('in the last 24 hours');
      }
      expect(await mine()).toHaveLength(20);
      await send({ kind: 'suggestion' }, getUserToken('joe-sub', 'joe@example.com')).expect(StatusCodes.CREATED);

      await (await getEntityManager()).query(`UPDATE user_requests SET created_at = created_at - interval '24 hours'`);
      await send(access).expect(StatusCodes.CREATED);
    });

    it('lets only one of two requests of different kinds sent at once take the last place', async () => {
      await addWithdrawn(19);

      const sent = await Promise.all([send({ kind: 'suggestion' }), send({ kind: 'more_data' })]);

      expect(sent.map(res => res.statusCode).sort()).toEqual([StatusCodes.CREATED, StatusCodes.TOO_MANY_REQUESTS]);
    });
  });

  it('closes with a message the requester sees, once', async () => {
    const { id } = (await send({ kind: 'suggestion' })).body;

    const res = await close(id, { reason: '  Added to the roadmap  ' });
    expect(res.statusCode).toBe(StatusCodes.OK);
    expect(res.body).toMatchObject({ status: 'finished', reason: 'Added to the roadmap', closed_by: 'super-admin@localhost' });

    const [own] = await mine();
    expect(own).toMatchObject({ status: 'finished', reason: 'Added to the roadmap' });
    expect(own.closed_at).toEqual(expect.any(String));
    expect(own.closed_by).toBeUndefined();

    expect((await close(id)).statusCode).toBe(StatusCodes.CONFLICT);
    expect((await request(app).delete(`/user-requests/${id}`).set(auth(janeToken))).statusCode).toBe(StatusCodes.CONFLICT);
  });

  it('closes only the other kinds, and decides only access requests', async () => {
    const suggestion = (await send({ kind: 'suggestion' })).body;
    const access = (
      await send({
        kind: 'access',
        datasets: [secret.slug],
        capabilities: ['preview'],
        requester_name: 'Jane',
        country: 'NL',
        organisation: 'WUR',
      })
    ).body;

    expect((await close(access.id)).statusCode).toBe(StatusCodes.BAD_REQUEST);
    const decide = await request(app)
      .post(`/user-requests/${suggestion.id}/decisions`)
      .set(auth(adminToken))
      .send({ decisions: [{ dataset: open.slug, approve: true }] });
    expect(decide.statusCode).toBe(StatusCodes.BAD_REQUEST);
    expect((await request(app).post(`/user-requests/${suggestion.id}/close`).set(auth(janeToken)).send({})).statusCode).toBe(
      StatusCodes.FORBIDDEN,
    );
  });

  it('lets the requester withdraw a pending one, which then cannot be closed', async () => {
    const { id } = (await send({ kind: 'more_data' })).body;

    await request(app).delete(`/user-requests/${id}`).set(auth(janeToken)).expect(StatusCodes.NO_CONTENT);

    expect((await mine())[0].status).toBe('withdrawn');
    expect((await close(id)).statusCode).toBe(StatusCodes.CONFLICT);
  });

  it('lists pending requests for admins by kind', async () => {
    const suggestion = (await send({ kind: 'suggestion' })).body;
    const moreData = (await send({ kind: 'more_data' })).body;

    const ids = async (query: string) =>
      (await request(app).get(`/user-requests${query}`).set(auth(adminToken)).expect(StatusCodes.OK)).body.map(
        (one: { id: string }) => one.id,
      );
    expect(await ids('')).toEqual([suggestion.id, moreData.id]);
    expect(await ids('?kind=more_data')).toEqual([moreData.id]);

    await close(suggestion.id).expect(StatusCodes.OK);
    expect(await ids('?kind=suggestion')).toEqual([]);
    expect(await ids('?kind=suggestion&status=all')).toEqual([suggestion.id]);
  });

  it('lists every pending request, however old, with the latest 200 of every state', async () => {
    const oldPending = (await send({ kind: 'suggestion' })).body;
    const oldFinished = (await send({ kind: 'suggestion' })).body;
    await close(oldFinished.id).expect(StatusCodes.OK);
    const manager = await getEntityManager();
    await manager.query(`UPDATE user_requests SET created_at = created_at - interval '1 day'`);
    await manager.query(
      `INSERT INTO user_requests (kind, requested_by, status) SELECT 'more_data', 'joe@example.com', 'finished' FROM generate_series(1, 200)`,
    );

    const ids = async (query: string): Promise<string[]> =>
      (await request(app).get(`/user-requests${query}`).set(auth(adminToken)).expect(StatusCodes.OK)).body.map(
        (one: { id: string }) => one.id,
      );
    const all = await ids('?status=all');
    expect(all).toHaveLength(201);
    expect(all.at(-1)).toBe(oldPending.id);
    expect(all).not.toContain(oldFinished.id);
    // The latest 200 are counted within the kind
    expect(await ids('?kind=suggestion&status=all')).toEqual([oldFinished.id, oldPending.id]);
  });

  describe('admin notes', () => {
    const putNotes = (id: string, admin_notes: string, token = adminToken) =>
      request(app).put(`/user-requests/${id}/admin-notes`).set(auth(token)).send({ admin_notes });

    it('are edited in any state by data-admins and super-admins, the last write winning', async () => {
      const { id } = (await send({ kind: 'suggestion' })).body;

      const first = await putNotes(id, 'Ask the GIS team');
      expect(first.statusCode).toBe(StatusCodes.OK);
      expect(first.body).toMatchObject({ admin_notes: 'Ask the GIS team', admin_notes_updated_by: 'super-admin@localhost' });
      expect(first.body.admin_notes_updated_at).toEqual(expect.any(String));

      await close(id).expect(StatusCodes.OK);
      const second = await putNotes(id, 'Done in v2', await getDataAdminToken());
      expect(second.statusCode).toBe(StatusCodes.OK);
      expect(second.body.admin_notes).toBe('Done in v2');

      const listed = await request(app).get('/user-requests?status=all').set(auth(adminToken)).expect(StatusCodes.OK);
      expect(listed.body[0].admin_notes).toBe('Done in v2');

      expect((await putNotes(id, '  ')).body.admin_notes).toBeNull();
    });

    it('are never shown to the requester, nor edited by them', async () => {
      const { id } = (await send({ kind: 'suggestion' })).body;
      await putNotes(id, 'Spam?').expect(StatusCodes.OK);

      const [own] = await mine();
      expect(own.admin_notes).toBeUndefined();
      expect(own.admin_notes_updated_by).toBeUndefined();
      expect((await putNotes(id, 'Mine now', janeToken)).statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('are kept on access requests too', async () => {
      const { id } = (
        await send({
          kind: 'access',
          datasets: [secret.slug],
          capabilities: ['preview'],
          requester_name: 'Jane',
          country: 'NL',
          organisation: 'WUR',
        })
      ).body;

      expect((await putNotes(id, 'Known researcher')).body).toMatchObject({ kind: 'access', admin_notes: 'Known researcher' });
      expect((await putNotes('0190a0a0-0000-7000-8000-000000000000', 'x')).statusCode).toBe(StatusCodes.NOT_FOUND);
    });
  });
});
