import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { StatusCodes } from 'http-status-codes';
import request from 'supertest';
import { app } from '../../src/app';
import EntitlementService, { resetEntitlementsCache } from '../../src/services/EntitlementService';
import { Capability } from '../../src/types/enums';
import { getEntityManager } from '../../src/utils/data-source';
import { addSyntheticData, syntheticDataOptions } from '../../src/utils/mock';
import { getDataAdminToken, getSuperAdminToken, getUserToken } from '../helper';
import DatasetService from '../../src/services/DatasetService';
import { Token } from '../../src/interfaces/Token';

const mockToken: Token = {
  sub: 'test-user-id',
  email: 'test@example.com',
  scope: 'user',
  raw: 'mock-token',
  isSuperAdmin: false,
  isDataAdmin: false,
  isInternalRequest: false,
};

describe('Testing entitlements routes', () => {
  const slug = 'test_dataset_1';
  const userEmail = 'data-admin@localhost';
  let token: string;

  beforeAll(async () => {
    token = await getDataAdminToken();
  });

  beforeEach(async () => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, id: 1 });
    const entityManager = await getEntityManager();
    const datasetService = new DatasetService();
    // Update dataset to "private" visibility to test entitlements
    const requestData = {
      entityManager,
      token: mockToken,
      entitlements: {},
    };
    await datasetService.updateDataset(requestData, dataset.slug, { visibility: 'private' });
    // Setup test entitlements, nested under "datasets" (see ADR-0032)
    await entityManager.query(`
        INSERT INTO entitlements (id, data) VALUES
        ('everyone', '{"datasets": {"${slug}": ["download"]}}'),
        ('${userEmail}', '{"datasets": {"${slug}": ["preview"]}}')
        `);
  });

  describe('GET /datasets/{datasetId}/entitlements', () => {
    it('responds with the list of entitlements', async () => {
      const res = await request(app).get(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({
        everyone: ['download'],
        [userEmail]: ['preview'],
      });
    });
  });

  describe('PUT /datasets/{datasetId}/entitlements', () => {
    it.each([{}, { everyone: ['download'], [userEmail]: ['preview'] }, { everyone: ['download'], [userEmail]: ['read'] }])(
      'changes the dataset entitlements',
      async payload => {
        const putRes = await request(app).put(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`).send(payload);
        expect(putRes.statusCode).toBe(StatusCodes.OK);
        const res = await request(app).get(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`);
        expect(res.body).toEqual(payload);
      },
    );

    it('updates capabilities for a dataset and reflects them in GET /datasets/:datasetId', async () => {
      // A non-admin token: an admin/data-admin token bypasses entitlements outright on
      // GET /datasets/:datasetId (see getCapabilities), so it would pass this test vacuously —
      // same reasoning as getUserToken's own doc comment.
      const subjectEmail = 'entitled-subject@example.com';
      const subjectToken = getUserToken('entitled-subject-id', subjectEmail);

      const initialRes = await request(app).get(`/datasets/${slug}`).set('Authorization', `Bearer ${subjectToken}`);
      expect(initialRes.statusCode).toBe(StatusCodes.OK);
      expect(initialRes.body.capabilities).toEqual([Capability.DOWNLOAD]); // "everyone" entitlement only, seeded in beforeEach

      const newEntitlements = { everyone: [Capability.DOWNLOAD], [subjectEmail]: [Capability.OBFUSCATE_AS_POINTS] };
      const putRes = await request(app).put(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`).send(newEntitlements);
      expect(putRes.statusCode).toBe(StatusCodes.OK);

      const updatedRes = await request(app).get(`/datasets/${slug}`).set('Authorization', `Bearer ${subjectToken}`);
      expect(updatedRes.statusCode).toBe(StatusCodes.OK);
      // Updated entitlements should be reflected in dataset capabilities: "everyone" + this subject's own grant
      expect(updatedRes.body.capabilities).toEqual([Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS]);
    });

    it('stores a typed email normalized, merging keys that differ only in case (docs/adr/0085)', async () => {
      const payload = {
        everyone: ['download'],
        ' Jane.Doe@Example.com': ['preview'],
        'jane.doe@example.com': ['download'],
        'Opaque-Sub': ['read'],
      };
      const expected = { everyone: ['download'], 'jane.doe@example.com': ['download', 'preview'], 'Opaque-Sub': ['read'] };

      const putRes = await request(app).put(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`).send(payload);
      expect(putRes.statusCode).toBe(StatusCodes.OK);
      expect(putRes.body).toEqual(expected);

      const res = await request(app).get(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`);
      expect(res.body).toEqual(expected);

      // The person whose token spells the email in capitals holds the grant
      const janeToken = getUserToken('jane-sub', 'JANE.DOE@EXAMPLE.COM');
      const janeRes = await request(app).get(`/datasets/${slug}`).set('Authorization', `Bearer ${janeToken}`);
      expect(janeRes.body.capabilities).toEqual([Capability.DOWNLOAD, Capability.PREVIEW]);
    });
  });

  describe('GET /configs/{configId}/entitlements', () => {
    const configId = 'test_config_1';

    beforeEach(async () => {
      const entityManager = await getEntityManager();
      await entityManager.query(`
        UPDATE entitlements SET data = data || jsonb_build_object('configs', jsonb_build_object('${configId}', '["download"]'::jsonb))
        WHERE id = 'everyone'
      `);
    });

    it('responds with the list of entitlements', async () => {
      const res = await request(app).get(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ everyone: ['download'] });
    });

    it('rejects a non-admin caller with no READ/WRITE capability for the config', async () => {
      const nonAdminToken = getUserToken('reader-id', 'reader@example.com');

      const res = await request(app).get(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${nonAdminToken}`);

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('allows a non-admin caller holding READ for the config', async () => {
      const readerEmail = 'reader-with-read@example.com';
      await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${token}`)
        .send({ everyone: ['download'], [readerEmail]: ['read'] });
      const readerToken = getUserToken('reader-with-read-id', readerEmail);

      const res = await request(app).get(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${readerToken}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ everyone: ['download'], [readerEmail]: ['read'] });
    });

    it('does not leak an unrelated subject grant to a caller holding only READ', async () => {
      const readerEmail = 'reader-only@example.com';
      const otherEmail = 'someone-else@example.com';
      await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${token}`)
        .send({ [readerEmail]: ['read'], [otherEmail]: ['write'] });
      const readerToken = getUserToken('reader-only-id', readerEmail);

      const res = await request(app).get(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${readerToken}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ [readerEmail]: ['read'] });
    });

    it('allows a non-admin caller holding WRITE for the config, seeing every other subject too', async () => {
      const writerEmail = 'reader-with-write@example.com';
      const otherEmail = 'someone-else@example.com';
      await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${token}`)
        .send({ everyone: ['download'], [writerEmail]: ['write'], [otherEmail]: ['read'] });
      const writerToken = getUserToken('reader-with-write-id', writerEmail);

      const res = await request(app).get(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${writerToken}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ everyone: ['download'], [writerEmail]: ['write'], [otherEmail]: ['read'] });
    });

    it('returns 401 with no token', async () => {
      const res = await request(app).get(`/configs/${configId}/entitlements`);
      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });
  });

  describe('PUT /configs/{configId}/entitlements', () => {
    const configId = 'test_config_1';

    it.each([{}, { everyone: ['download'], [userEmail]: ['preview'] }, { everyone: ['download'], [userEmail]: ['read'] }])(
      'changes the config entitlements',
      async payload => {
        const putRes = await request(app).put(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${token}`).send(payload);
        expect(putRes.statusCode).toBe(StatusCodes.OK);
        const res = await request(app).get(`/configs/${configId}/entitlements`).set('Authorization', `Bearer ${token}`);
        expect(res.body).toEqual(payload);
      },
    );

    it('rejects a non-admin caller with no existing WRITE grant, even for a fresh plugin-owned config (no more self-service first access on this endpoint — see PUT /configs/{configId})', async () => {
      const callerToken = getUserToken('first-access-id', 'first-access@example.com');
      const pluginConfigId = 'plugin:my-plugin:settings';

      const res = await request(app)
        .put(`/configs/${pluginConfigId}/entitlements`)
        .set('Authorization', `Bearer ${callerToken}`)
        .send({ 'first-access@example.com': [Capability.WRITE] });

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('rejects a non-admin caller with no grant on a non-plugin config id, even with no row yet', async () => {
      const callerToken = getUserToken('first-access-id', 'first-access@example.com');

      const res = await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${callerToken}`)
        .send({ 'first-access@example.com': [Capability.WRITE] });

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('rejects a non-admin caller on a config that already exists but has no grants yet', async () => {
      const entityManager = await getEntityManager();
      await entityManager.getRepository('JsonStorage').save({ id: configId, data: { some: 'value' } });
      const nonAdminToken = getUserToken('existing-config-id', 'existing-config@example.com');

      const res = await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${nonAdminToken}`)
        .send({ 'existing-config@example.com': [Capability.WRITE] });

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('rejects a non-admin caller lacking WRITE once the config already has grants', async () => {
      await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${token}`)
        .send({ [userEmail]: [Capability.READ] });
      const noWriteToken = getUserToken('no-write-id', 'no-write@example.com');

      const res = await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${noWriteToken}`)
        .send({ 'no-write@example.com': [Capability.READ] });

      expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    });

    it('allows a non-admin caller holding WRITE on the config even though grants already exist', async () => {
      const writeHolderEmail = 'write-holder@example.com';
      await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${token}`)
        .send({ [writeHolderEmail]: [Capability.WRITE] });
      const writeHolderToken = getUserToken('write-holder-id', writeHolderEmail);

      const res = await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${writeHolderToken}`)
        .send({ [writeHolderEmail]: [Capability.WRITE], [userEmail]: [Capability.READ] });

      expect(res.statusCode).toBe(StatusCodes.OK);
    });

    it('returns 401 with no token', async () => {
      const res = await request(app).put(`/configs/${configId}/entitlements`).send({});
      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });

    it('rejects a non-array capability value at the schema layer instead of persisting it', async () => {
      const poisonToken = getUserToken('poison-id', 'poison@example.com');

      const res = await request(app)
        .put(`/configs/${configId}/entitlements`)
        .set('Authorization', `Bearer ${poisonToken}`)
        .send({ everyone: { poisoned: true } });

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });
  });

  describe('Scope isolation between datasets and configs', () => {
    it('does not leak PUT /configs/{id}/entitlements into GET /datasets/{id}/entitlements, or vice versa, for a colliding id', async () => {
      // Reuses the dataset slug seeded in the top-level beforeEach as the config id
      const collisionId = slug;
      const configPayload = { everyone: ['preview'] };

      const putConfigRes = await request(app)
        .put(`/configs/${collisionId}/entitlements`)
        .set('Authorization', `Bearer ${token}`)
        .send(configPayload);
      expect(putConfigRes.statusCode).toBe(StatusCodes.OK);

      // The dataset's own entitlements, seeded in the top-level beforeEach, must be unaffected
      const datasetRes = await request(app).get(`/datasets/${collisionId}/entitlements`).set('Authorization', `Bearer ${token}`);
      expect(datasetRes.statusCode).toBe(StatusCodes.OK);
      expect(datasetRes.body).toEqual({ everyone: ['download'], [userEmail]: ['preview'] });

      // And the config entitlements must be exactly what was PUT, not merged with the dataset's
      const configRes = await request(app).get(`/configs/${collisionId}/entitlements`).set('Authorization', `Bearer ${token}`);
      expect(configRes.statusCode).toBe(StatusCodes.OK);
      expect(configRes.body).toEqual(configPayload);
    });
  });

  describe('Getting entitlements from external provider successfully', () => {
    it('merges local and remote entitlements, sliced to the requested scope', async () => {
      process.env.ENTITLEMENTS_ENDPOINT = 'http://mock-entitlements';

      const expectedEntitlements = {
        'dataset-1': [Capability.DOWNLOAD],
        'dataset-2': [Capability.PREVIEW],
        test_dataset_1: [Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW],
      };

      // Mock callEntitlementsEndpoint function
      const remoteEntitlements = {
        'dataset-1': [Capability.DOWNLOAD],
        'dataset-2': [Capability.PREVIEW],
        test_dataset_1: [Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW],
      };

      const callEntitlementsEndpointSpy = jest
        .spyOn(EntitlementService.prototype, 'callEntitlementsEndpoint')
        .mockResolvedValue({ datasets: remoteEntitlements, configs: {} });

      const res = await request(app).get('/entitlements').query({ scope: 'datasets' }).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual(expectedEntitlements);

      // Clean up
      delete process.env.ENTITLEMENTS_ENDPOINT;
      callEntitlementsEndpointSpy.mockRestore();
    });
  });

  describe('Caching the external provider reply per token', () => {
    const endpoint = 'http://mock-entitlements';
    const subjectEmail = 'cached-subject@example.com';
    let subjectToken: string;
    let fetchSpy: jest.SpiedFunction<typeof fetch>;

    beforeEach(() => {
      // Before setting the endpoint: getUserToken resets the test env, which unsets ENTITLEMENTS_ENDPOINT.
      subjectToken = getUserToken('cached-subject-id', subjectEmail);
      process.env.ENTITLEMENTS_ENDPOINT = endpoint;
      resetEntitlementsCache();
      fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockResolvedValue({ ok: true, json: async () => [{ [slug]: [Capability.PREVIEW] }] } as Response);
    });

    afterEach(() => {
      delete process.env.ENTITLEMENTS_ENDPOINT;
      fetchSpy.mockRestore();
    });

    const externalCalls = () => fetchSpy.mock.calls.filter(([url]) => url === endpoint).length;
    const getCapabilities = async () => {
      const res = await request(app).get(`/datasets/${slug}`).set('Authorization', `Bearer ${subjectToken}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      return res.body.capabilities;
    };
    const putGrants = async (grants: Record<string, Capability[]>) => {
      await request(app).put(`/datasets/${slug}/entitlements`).set('Authorization', `Bearer ${token}`).send(grants).expect(StatusCodes.OK);
    };

    it('calls the external endpoint once for two requests with the same token', async () => {
      expect(await getCapabilities()).toEqual([Capability.DOWNLOAD, Capability.PREVIEW]);
      expect(await getCapabilities()).toEqual([Capability.DOWNLOAD, Capability.PREVIEW]);

      expect(externalCalls()).toBe(1);
    });

    it('shows a revoked local grant at once, while the external grant still comes from the cache', async () => {
      await putGrants({ everyone: [Capability.DOWNLOAD], [subjectEmail]: [Capability.OBFUSCATE_AS_POINTS] });
      expect(await getCapabilities()).toEqual([Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW]);

      await putGrants({ everyone: [Capability.DOWNLOAD] });

      expect(await getCapabilities()).toEqual([Capability.DOWNLOAD, Capability.PREVIEW]);
      expect(externalCalls()).toBe(1);
    });
  });

  describe('GET /entitlements?scope=', () => {
    // A non-admin token: these assert grants held, which a Privileged caller's response extends
    // with every config row (see the Privileged caller block below).
    let userToken: string;

    beforeEach(() => {
      userToken = getUserToken('grant-holder-id', 'grant-holder@example.com');
    });

    it('returns the configs sub-map (empty when the subject has no configs grants)', async () => {
      const res = await request(app).get('/entitlements').query({ scope: 'configs' }).set('Authorization', `Bearer ${userToken}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({});
    });

    it('returns the configs sub-map populated when the subject has configs grants', async () => {
      const entityManager = await getEntityManager();
      await entityManager.query(`
        UPDATE entitlements SET data = data || '{"configs": {"dashboard_1": ["read", "write"]}}'::jsonb WHERE id = 'everyone'
      `);

      const res = await request(app).get('/entitlements').query({ scope: 'configs' }).set('Authorization', `Bearer ${userToken}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ dashboard_1: ['read', 'write'] });
    });

    it('returns 400 when scope is missing', async () => {
      const res = await request(app).get('/entitlements').set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('returns 400 when scope is invalid', async () => {
      const res = await request(app).get('/entitlements').query({ scope: 'not-a-real-scope' }).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    describe('scope=dashboards (Config Kind filter)', () => {
      beforeEach(async () => {
        const entityManager = await getEntityManager();
        await entityManager.query(`
          UPDATE entitlements
          SET data = data || '{"configs": {"dashboards:1": ["read"], "dashboards:2": ["read"], "look_and_feel": ["read"], "plugin:weather-widget:dashboards:1": ["read"]}}'::jsonb
          WHERE id = 'everyone'
        `);
      });

      it('returns only the configs entries of Config Kind dashboards, including a plugin-owned one', async () => {
        const res = await request(app).get('/entitlements').query({ scope: 'dashboards' }).set('Authorization', `Bearer ${userToken}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body).toEqual({
          'dashboards:1': ['read'],
          'dashboards:2': ['read'],
          'plugin:weather-widget:dashboards:1': ['read'],
        });
      });

      it('still returns every configs entry unfiltered for scope=configs (no regression)', async () => {
        const res = await request(app).get('/entitlements').query({ scope: 'configs' }).set('Authorization', `Bearer ${userToken}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body).toEqual({
          'dashboards:1': ['read'],
          'dashboards:2': ['read'],
          look_and_feel: ['read'],
          'plugin:weather-widget:dashboards:1': ['read'],
        });
      });
    });

    describe('Privileged caller', () => {
      beforeEach(async () => {
        const entityManager = await getEntityManager();
        const repo = entityManager.getRepository('JsonStorage');
        await repo.save([
          { id: 'plugin:dashboards:dashboards:owned_by_someone', data: {} },
          { id: 'plugin:dashboards:dashboards:deleted', data: {} },
          { id: 'look_and_feel', data: {} },
        ]);
        await repo.softDelete({ id: 'plugin:dashboards:dashboards:deleted' });
        await entityManager.query(`
          UPDATE entitlements SET data = data || '{"configs": {"dashboards:granted": ["read"]}}'::jsonb WHERE id = 'everyone'
        `);
      });

      it('gets READ and WRITE on every config row under scope=dashboards, on top of its real grants', async () => {
        const res = await request(app).get('/entitlements').query({ scope: 'dashboards' }).set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body).toEqual({
          'dashboards:granted': ['read'],
          'plugin:dashboards:dashboards:owned_by_someone': [Capability.READ, Capability.WRITE],
        });
      });

      it('gets READ and WRITE on every config row under scope=configs', async () => {
        const res = await request(app).get('/entitlements').query({ scope: 'configs' }).set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body).toMatchObject({
          'dashboards:granted': ['read'],
          'plugin:dashboards:dashboards:owned_by_someone': [Capability.READ, Capability.WRITE],
          look_and_feel: [Capability.READ, Capability.WRITE],
        });
        expect(res.body).not.toHaveProperty(['plugin:dashboards:dashboards:deleted']);
      });

      it('keeps scope=datasets to the grants held', async () => {
        const res = await request(app).get('/entitlements').query({ scope: 'datasets' }).set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        expect(res.body).toEqual({ [slug]: ['download', 'preview'] });
      });

      it.each(['dashboards', 'configs'])(
        'does not give a non-privileged caller READ or WRITE on config rows under scope=%s',
        async scope => {
          const res = await request(app).get('/entitlements').query({ scope }).set('Authorization', `Bearer ${userToken}`);
          expect(res.statusCode).toBe(StatusCodes.OK);
          expect(res.body).toEqual({ 'dashboards:granted': ['read'] });
        },
      );
    });
  });

  it('responds with an error', async () => {
    process.env.ENTITLEMENTS_ENDPOINT = 'http://mock-entitlements';

    const detail = 'Failed to fetch entitlements from endpoint: message';
    const callEntitlementsEndpointSpy = jest
      .spyOn(EntitlementService.prototype, 'callEntitlementsEndpoint')
      .mockRejectedValue(new Error(detail));

    const res = await request(app).get(`/entitlements`).query({ scope: 'datasets' }).set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toBe(StatusCodes.INTERNAL_SERVER_ERROR);
    expect(res.body).toHaveProperty('detail', detail);

    // Clean up
    delete process.env.ENTITLEMENTS_ENDPOINT;
    callEntitlementsEndpointSpy.mockRestore();
  });
});

describe('Testing the email-settings config item, which has its own endpoints', () => {
  const ID = 'email-settings';
  const path = `/configs/${ID}/entitlements`;
  let superAdminToken: string;

  beforeAll(async () => {
    superAdminToken = await getSuperAdminToken();
  });

  const configGrantRows = async () => {
    const manager = await getEntityManager();
    return manager.query(`SELECT id FROM entitlements WHERE data->'configs'->>$1 IS NOT NULL`, [ID]);
  };

  it.each(['GET', 'PUT'] as const)('%s /configs/email-settings/entitlements is a 403 Forbidden for a super-admin', async method => {
    const payload = { everyone: ['read', 'write'], 'admin@example.com': ['write'] };
    const req = method === 'GET' ? request(app).get(path) : request(app).put(path).send(payload);

    const res = await req.set('Authorization', `Bearer ${superAdminToken}`);

    expect(res.statusCode).toBe(StatusCodes.FORBIDDEN);
    expect(await configGrantRows()).toEqual([]);
  });

  describe('GET /entitlements?scope=configs', () => {
    beforeEach(async () => {
      const manager = await getEntityManager();
      await manager.query(
        `INSERT INTO entitlements (id, data) VALUES ('everyone', '{"configs": {"${ID}": ["read", "write"], "theme": ["read"]}}')`,
      );
      await manager.getRepository('JsonStorage').save([
        { id: ID, data: { admin_recipients: [] } },
        { id: 'theme', data: {} },
      ]);
    });

    it('leaves email-settings out for a plain user, and still lists the other config item', async () => {
      const userToken = getUserToken('grant-holder-id', 'grant-holder@example.com');

      const res = await request(app).get('/entitlements').query({ scope: 'configs' }).set('Authorization', `Bearer ${userToken}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toEqual({ theme: ['read'] });
    });

    it('leaves email-settings out for a super-admin, and still lists the other config item', async () => {
      const res = await request(app).get('/entitlements').query({ scope: 'configs' }).set('Authorization', `Bearer ${superAdminToken}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveProperty('theme');
      expect(res.body).not.toHaveProperty(ID);
    });
  });
});
