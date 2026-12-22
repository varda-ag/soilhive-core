import { describe, it, expect, beforeAll, beforeEach, afterEach, jest } from '@jest/globals';
import { EntityManager } from 'typeorm';
import { RequestData } from '../../src/interfaces/RequestData';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { getSubject } from '../../src/utils/auth';
import { EVERYONE } from '../../src/constants/constants';
import { Token } from '../../src/interfaces/Token';
import { addDataset, addLicense } from '../../src/utils/mock';
import EntitlementService, { resetEntitlementsCache } from '../../src/services/EntitlementService';
import DatasetService from '../../src/services/DatasetService';
import { EntitlementScope, ConfigKind, CapabilityGrants } from '../../src/types/Entitlements';
import { Capability } from '../../src/types/enums';
import { IngestionStatus } from '../../src/types/data';
import DatasetEntity from '../../src/entities/Dataset';
import LicenseEntity from '../../src/entities/License';
import { log } from '../../src/utils/logger';
import { getEntitlementsCacheTtlMs } from '../../src/utils/utils';
import { inBypassedRequest } from '../cache-bypass';
import * as slugs from '../../src/utils/slugs';

const mockToken: Token = {
  sub: 'test-user-id',
  email: 'test@example.com',
  scope: 'user',
  raw: 'mock-token',
  isSuperAdmin: false,
  isDataAdmin: false,
  isInternalRequest: false,
};

let entityManager: EntityManager;
let requestData: RequestData;

const service = new EntitlementService();

describe('EntitlementService', () => {
  beforeAll(async () => {
    entityManager = await getEntityManager();
    requestData = {
      entityManager,
      token: mockToken,
      entitlements: {},
    };
  });

  beforeEach(async () => {
    await addDataset('dataset-1', [0, 0, 1, 1]);
    await addDataset('dataset-2', [0, 0, 1, 1]);
    await addDataset('dataset-3', [0, 0, 1, 1]);
    const datasetService = new DatasetService();
    // Update all datasets to "private" visibility to test entitlements
    await datasetService.updateDataset(requestData, 'dataset-1', { visibility: 'private' });
    await datasetService.updateDataset(requestData, 'dataset-2', { visibility: 'private' });
    await datasetService.updateDataset(requestData, 'dataset-3', { visibility: 'private' });
    // Update dataset-1 slug to test slug history handling
    await datasetService.updateDataset(requestData, 'dataset-1', { name: 'dataset-1-renamed' });
    // Fill DB with test entitlements, nested under "datasets" (see ADR-0032)
    await entityManager.query(`
      INSERT INTO entitlements (id, data) VALUES
      ('everyone', '{"datasets": {"dataset-1": ["download"]}}'),
      ('user1@example.com', '{"datasets": {"dataset-1": ["obfuscate_as_points", "preview", "download"]}}'),
      ('user2@example.com', '{"datasets": {"dataset-2": ["obfuscate_as_points"]}}'),
      ('user3@example.com', '{"datasets": {"dataset-3": ["obfuscate_as_points"], "dataset-1": ["obfuscate_as_points"]}}'),
      ('user4@example.com', '{"datasets": {"spatial_filter": ["download"]}}')
    `);
  });

  // Grants below are seeded under 'dataset-1', the slug from *before* the rename in this
  // beforeEach — getUserEntitlements is expected to expand them across the entity's whole slug
  // history, so a grant made before a rename is visible under both the old and the new slug.
  it.each([
    [undefined, { 'dataset-1': [Capability.DOWNLOAD], 'dataset-1-renamed': [Capability.DOWNLOAD] }],
    ['not-existing', { 'dataset-1': [Capability.DOWNLOAD], 'dataset-1-renamed': [Capability.DOWNLOAD] }],
    [
      'user1@example.com',
      {
        'dataset-1': [Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW],
        'dataset-1-renamed': [Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW],
      },
    ],
    [
      'user2@example.com',
      {
        'dataset-1': [Capability.DOWNLOAD],
        'dataset-1-renamed': [Capability.DOWNLOAD],
        'dataset-2': [Capability.OBFUSCATE_AS_POINTS],
      },
    ],
    [
      'user3@example.com',
      {
        'dataset-1': [Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS],
        'dataset-1-renamed': [Capability.DOWNLOAD, Capability.OBFUSCATE_AS_POINTS],
        'dataset-3': [Capability.OBFUSCATE_AS_POINTS],
      },
    ],
  ])('should retrieve user entitlements by ID, expanded across the entity slug history', async (id, expectedDatasets) => {
    const entitlements = await service.getUserEntitlements(requestData, id);
    expect(entitlements).toEqual({ datasets: expectedDatasets, configs: {} });
  });

  it('leaves a key with no matching Dataset untouched, alongside one that does get expanded', async () => {
    await entityManager.query(`
      INSERT INTO entitlements (id, data) VALUES ('user5@example.com', '{"datasets": {"totally-unrelated-key": ["preview"]}}')
    `);

    const entitlements = await service.getUserEntitlements(requestData, 'user5@example.com');
    // 'dataset-1' (EVERYONE's grant) is expanded to every slug the dataset has had; the unrelated key is passed through as-is.
    expect(entitlements).toEqual({
      datasets: {
        'dataset-1': [Capability.DOWNLOAD],
        'dataset-1-renamed': [Capability.DOWNLOAD],
        'totally-unrelated-key': [Capability.PREVIEW],
      },
      configs: {},
    });
  });

  it('treats a "__proto__" grant key as an ordinary entry instead of crashing on it', async () => {
    // A row keyed literally "__proto__" is a real, storable JSON key — JSON.parse never treats it
    // as prototype pollution — but the merge accumulator used to be a plain {}, whose inherited
    // __proto__ accessor made this key look "already populated" and crash on a non-iterable spread.
    // jsonb_set (not `||`, which would replace the whole "datasets" object and drop 'dataset-1')
    // nests it alongside the top-level beforeEach's 'dataset-1' grant, so slug-history expansion
    // still runs and exercises `expandAcrossSlugHistory`'s own accumulator too, not just the merge.
    await entityManager.query(`
      UPDATE entitlements SET data = jsonb_set(data, '{datasets,__proto__}', '["preview"]'::jsonb)
      WHERE id = 'everyone'
    `);

    const entitlements = await service.getUserEntitlements(requestData, 'unrelated-caller@example.com');

    // Computed key, not a literal `'__proto__': ...` property — the latter sets the object
    // literal's own prototype (the same special-casing this whole bug is about), rather than
    // creating an own property, and would defeat this assertion.
    expect(entitlements.datasets).toEqual({
      ['__proto__']: [Capability.PREVIEW],
      'dataset-1': [Capability.DOWNLOAD],
      'dataset-1-renamed': [Capability.DOWNLOAD],
    });
    expect(Object.getPrototypeOf(entitlements.datasets)).toBeNull();
  });

  it('skips a malformed (non-array) capability grant instead of throwing, and still returns well-formed keys', async () => {
    // beforeEach already seeds an 'everyone' row (under `datasets`); merge `configs` into it here
    // rather than inserting a fresh row, which would collide on the primary key.
    await entityManager.query(`
      UPDATE entitlements SET data = data || '{"configs": {"probe_config": {"poisoned": true}, "good_config": ["read"]}}'::jsonb
      WHERE id = 'everyone'
    `);

    const entitlements = await service.getUserEntitlements(requestData, 'unrelated-victim@example.com');

    expect(entitlements.configs).toEqual({ good_config: [Capability.READ] });
  });

  it('merges a grant under a historical slug with one already under the current slug for the same Dataset', async () => {
    await entityManager.query(`
      INSERT INTO entitlements (id, data) VALUES
      ('user6@example.com', '{"datasets": {"dataset-1": ["preview"], "dataset-1-renamed": ["download"]}}')
    `);

    const entitlements = await service.getUserEntitlements(requestData, 'user6@example.com');
    expect(entitlements).toEqual({
      datasets: {
        'dataset-1': [Capability.DOWNLOAD, Capability.PREVIEW],
        'dataset-1-renamed': [Capability.DOWNLOAD, Capability.PREVIEW],
      },
      configs: {},
    });
  });

  describe('when the external endpoint grants entitlements', () => {
    // The external result may come from the per-token cache, so merging local grants must not write into it.
    let callSpy: jest.SpiedFunction<typeof service.callEntitlementsEndpoint>;

    beforeEach(async () => {
      await entityManager.query(`
        INSERT INTO entitlements (id, data) VALUES ('user8@example.com', '{"datasets": {"local-b": ["download"], "shared-key": ["download"]}}')
      `);
    });

    afterEach(() => {
      callSpy.mockRestore();
    });

    const stubExternal = (datasets: CapabilityGrants) => {
      const external = { datasets: Object.assign(Object.create(null), datasets), configs: Object.create(null) };
      callSpy = jest.spyOn(service, 'callEntitlementsEndpoint').mockResolvedValue(external);
      return external;
    };

    it('does not write local grants into the external result', async () => {
      const external = stubExternal({ 'external-a': [Capability.PREVIEW] });

      await service.getUserEntitlements(requestData, 'user8@example.com');

      expect(external).toEqual({ datasets: { 'external-a': [Capability.PREVIEW] }, configs: {} });
    });

    it('unions a key granted both externally and locally, leaving the external capability list unchanged', async () => {
      const externalCapabilities = [Capability.PREVIEW];
      stubExternal({ 'shared-key': externalCapabilities });

      const entitlements = await service.getUserEntitlements(requestData, 'user8@example.com');

      expect(entitlements.datasets?.['shared-key']).toEqual([Capability.DOWNLOAD, Capability.PREVIEW]);
      expect(externalCapabilities).toEqual([Capability.PREVIEW]);
    });
  });

  it('expands a grant on a renamed entity of a type other than Dataset (e.g. License)', async () => {
    const license = await addLicense('license-a');
    await entityManager.query(
      `INSERT INTO entitlements (id, data) VALUES ('user7@example.com', jsonb_build_object('datasets', jsonb_build_object($1::text, '["preview"]'::jsonb)))`,
      [license.slug],
    );

    const licenseRepo = entityManager.getRepository(LicenseEntity);
    await licenseRepo.update({ id: license.id }, { name: 'license-a-renamed' });
    const renamed = await licenseRepo.findOneByOrFail({ id: license.id });
    expect(renamed.slug).not.toBe(license.slug);

    const entitlements = await service.getUserEntitlements(requestData, 'user7@example.com');
    expect(entitlements).toEqual({
      datasets: {
        'dataset-1': [Capability.DOWNLOAD], // EVERYONE's grant, always merged in
        'dataset-1-renamed': [Capability.DOWNLOAD],
        [license.slug]: [Capability.PREVIEW],
        [renamed.slug]: [Capability.PREVIEW],
      },
      configs: {},
    });
  });

  it('resolves a grant made before a chain of renames to every slug in the chain, not just the final one', async () => {
    const datasetService = new DatasetService();
    const originalSlug = 'dataset-2';

    await entityManager.query(
      `INSERT INTO entitlements (id, data) VALUES ('user8@example.com', jsonb_build_object('datasets', jsonb_build_object($1::text, '["preview"]'::jsonb)))`,
      [originalSlug],
    );

    const afterFirstRename = await datasetService.updateDataset(requestData, originalSlug, { name: 'dataset-2-renamed-once' });
    const afterSecondRename = await datasetService.updateDataset(requestData, afterFirstRename.slug, { name: 'dataset-2-renamed-twice' });
    const afterThirdRename = await datasetService.updateDataset(requestData, afterSecondRename.slug, { name: 'dataset-2-renamed-thrice' });
    // Three distinct slugs, none equal to the original — otherwise this test would not exercise a chain.
    expect(new Set([originalSlug, afterFirstRename.slug, afterSecondRename.slug, afterThirdRename.slug]).size).toBe(4);

    const entitlements = await service.getUserEntitlements(requestData, 'user8@example.com');
    expect(entitlements).toEqual({
      datasets: {
        'dataset-1': [Capability.DOWNLOAD], // EVERYONE's grant, always merged in
        'dataset-1-renamed': [Capability.DOWNLOAD],
        [originalSlug]: [Capability.PREVIEW],
        [afterFirstRename.slug]: [Capability.PREVIEW],
        [afterSecondRename.slug]: [Capability.PREVIEW],
        [afterThirdRename.slug]: [Capability.PREVIEW],
      },
      configs: {},
    });
  });

  it.each([
    ['not-existing', {}],
    [
      'dataset-1',
      {
        everyone: [Capability.DOWNLOAD],
        'user1@example.com': [Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW, Capability.DOWNLOAD],
        'user3@example.com': [Capability.OBFUSCATE_AS_POINTS],
      },
    ],
    ['dataset-2', { 'user2@example.com': [Capability.OBFUSCATE_AS_POINTS] }],
    ['spatial_filter', { 'user4@example.com': [Capability.DOWNLOAD] }],
  ])('should retrieve entity entitlements', async (slug, expectedEntitlements) => {
    const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, slug);
    expect(entitlements).toEqual(expectedEntitlements);
  });

  it('treats a subject id of "__proto__" as an ordinary grantee instead of hijacking the result map', async () => {
    // A subject id can legitimately be "__proto__" (e.g. a non-admin WRITE holder adding it as an
    // extra grantee in a follow-up PUT). entitiesToEntitlements's `acc[id] = capabilities` is a plain assignment, which on
    // a plain {} would silently repoint the accumulator's own prototype instead of storing an entry.
    await entityManager.query(`
      INSERT INTO entitlements (id, data) VALUES ('__proto__', '{"datasets": {"dataset-2": ["read"]}}')
    `);

    const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-2');

    expect(entitlements).toEqual({
      'user2@example.com': [Capability.OBFUSCATE_AS_POINTS],
      ['__proto__']: [Capability.READ],
    });
    expect(Object.getPrototypeOf(entitlements)).toBeNull();
  });

  it.each([
    ['not-existing-entity', { 'user@example.com': [Capability.OBFUSCATE_AS_POINTS] } as CapabilityGrants],
    ['another-not-existing-entity', {}],
    ['dataset-1', {}],
    [
      'dataset-1',
      {
        everyone: [Capability.DOWNLOAD],
        'user1@example.com': [Capability.OBFUSCATE_AS_POINTS],
        'another@example.com': [Capability.OBFUSCATE_AS_POINTS],
      } as CapabilityGrants,
    ],
    ['dataset-2', { 'another@example.com': [Capability.OBFUSCATE_AS_POINTS] } as CapabilityGrants],
  ])('should set entitlements to entity and return the updated entitlements', async (slug: string, payload: CapabilityGrants) => {
    const result = await service.setEntityEntitlements(requestData, EntitlementScope.DATASETS, slug, payload);
    expect(result).toEqual(payload);
    const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, slug);
    expect(entitlements).toEqual(payload);
  });

  // Another transaction changes EVERYONE's row and holds its lock until it commits, while
  // setEntityEntitlements writes another key on that row. A read-modify-write (findBy + save) read
  // the row before the other transaction committed, then saved that old copy over its change.
  describe('setEntityEntitlements while another transaction changes the same row', () => {
    const waitUntilBlocked = async (pid: number): Promise<void> => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const [{ blocked }] = await entityManager.query(`SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked`, [pid]);
        if (blocked) {
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      throw new Error(`Backend ${pid} never waited on a lock`);
    };

    it.each([
      {
        name: "keeps a Dataset grant stripped meanwhile, when a plugin's list is saved",
        change: `UPDATE entitlements SET data = jsonb_set(data, '{datasets}', (data->'datasets') - 'dataset-1') WHERE id = 'everyone'`,
        scope: EntitlementScope.PLUGINS,
        slug: 'zones',
        grants: { everyone: [] } as CapabilityGrants,
        expected: { datasets: {}, plugins: { zones: [] } },
      },
      {
        name: "keeps a Restricted plugin's marker added meanwhile, when a Dataset's grants are saved",
        change: `UPDATE entitlements SET data = jsonb_set(data, '{plugins}', '{"zones": []}') WHERE id = 'everyone'`,
        scope: EntitlementScope.DATASETS,
        slug: 'dataset-2',
        grants: { everyone: [Capability.PREVIEW] } as CapabilityGrants,
        expected: { datasets: { 'dataset-1': [Capability.DOWNLOAD], 'dataset-2': [Capability.PREVIEW] }, plugins: { zones: [] } },
      },
    ])('$name', async ({ change, scope, slug, grants, expected }) => {
      const dataSource = await getDataSource();
      const other = dataSource.createQueryRunner();
      const writer = dataSource.createQueryRunner();
      let writing: Promise<unknown> | undefined;
      try {
        await other.startTransaction();
        await other.query(change);
        await writer.startTransaction();
        const [{ pid }] = await writer.query('SELECT pg_backend_pid() AS pid');
        writing = service.setEntityEntitlements({ ...requestData, entityManager: writer.manager }, scope, slug, grants);
        await waitUntilBlocked(pid);
        await other.commitTransaction();
        await writing;
        await writer.commitTransaction();
      } finally {
        if (other.isTransactionActive) {
          await other.rollbackTransaction();
        }
        await other.release();
        await writing?.catch(() => undefined);
        if (writer.isTransactionActive) {
          await writer.rollbackTransaction();
        }
        await writer.release();
      }

      const [row] = await entityManager.query(`SELECT data FROM entitlements WHERE id = 'everyone'`);
      expect(row.data).toEqual(expected);
    });
  });

  describe('deleteEntityEntitlements', () => {
    // The fixture renames dataset-1 to dataset-1-renamed and only then inserts entitlements
    // keyed under the now-historical "dataset-1", which is exactly the case that used to be
    // missed: the read side resolves slug history, so those keys were honoured, but the
    // delete side stripped only the slug it was handed.
    it('strips keys stored under a historical slug when given the current one', async () => {
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');

      const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');
      expect(entitlements).toEqual({});
    });

    it('strips keys when given a historical slug', async () => {
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1');

      const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1');
      expect(entitlements).toEqual({});
    });

    it('leaves entitlements to other entities untouched', async () => {
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');

      // user3 held both dataset-1 and dataset-3; only the dataset-1 key should be gone
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-2')).toEqual({
        'user2@example.com': [Capability.OBFUSCATE_AS_POINTS],
      });
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-3')).toEqual({
        'user3@example.com': [Capability.OBFUSCATE_AS_POINTS],
      });
      // A key with no slug_history row at all must survive
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'spatial_filter')).toEqual({
        'user4@example.com': [Capability.DOWNLOAD],
      });
    });

    it('keeps rows whose data becomes empty', async () => {
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');

      // user1 held only dataset-1, so its "datasets" scope is now {} — the row is a subject
      // record, not an entitlement, and is deliberately retained
      const rows = await entityManager.query(`SELECT data FROM entitlements WHERE id = 'user1@example.com'`);
      expect(rows).toHaveLength(1);
      expect(rows[0].data).toEqual({ datasets: {} });
    });

    it('strips a non-entity key that has no slug history', async () => {
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'spatial_filter');

      expect(await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'spatial_filter')).toEqual({});
    });

    it('is idempotent and a no-op for an unknown slug', async () => {
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');
      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'never-existed');

      expect(await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-2')).toEqual({
        'user2@example.com': [Capability.OBFUSCATE_AS_POINTS],
      });
    });

    it('only touches rows that hold one of the slugs', async () => {
      // xmin is the transaction that last wrote the row: unchanged means the row was not
      // rewritten at all. Without the WHERE predicate the update rewrites and row-locks
      // every row in the table, which a caller inside a long transaction would hold for
      // that transaction's whole duration.
      const before = await entityManager.query(`SELECT xmin::text FROM entitlements WHERE id = 'user2@example.com'`);

      await service.deleteEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');

      const after = await entityManager.query(`SELECT xmin::text FROM entitlements WHERE id = 'user2@example.com'`);
      expect(after[0].xmin).toEqual(before[0].xmin);
    });

    describe('configs scope', () => {
      const configKey = 'dashboard-1';

      beforeEach(async () => {
        await entityManager.query(`
          INSERT INTO entitlements (id, data) VALUES ('config-user1@example.com', '{"configs": {"${configKey}": ["read"]}}')
        `);
      });

      it('gets entitlements set for a config key', async () => {
        const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey);
        expect(entitlements).toEqual({ 'config-user1@example.com': [Capability.READ] });
      });

      it('skips a malformed (non-array) capability grant instead of returning it as-is', async () => {
        await entityManager.query(`
          INSERT INTO entitlements (id, data) VALUES ('config-user2@example.com', '{"configs": {"${configKey}": {"poisoned": true}}}')
        `);

        const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey);

        expect(entitlements).toEqual({ 'config-user1@example.com': [Capability.READ] });
      });

      it('sets entitlements for a config key and returns the updated entitlements', async () => {
        const payload = { 'config-user1@example.com': [Capability.READ], 'config-user2@example.com': [Capability.WRITE] };
        const result = await service.setEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey, payload);
        expect(result).toEqual(payload);
        expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual(payload);
      });

      it('deletes entitlements for a config key without touching the datasets scope', async () => {
        await service.deleteEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey);

        expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual({});
        // datasets scope entitlements, seeded in the top-level beforeEach, must be untouched
        expect(await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1')).toEqual({
          everyone: [Capability.DOWNLOAD],
          'user1@example.com': [Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW, Capability.DOWNLOAD],
          'user3@example.com': [Capability.OBFUSCATE_AS_POINTS],
        });
      });

      // `dataset-1` is renamed to `dataset-1-renamed` in the top-level beforeEach, so both
      // strings sit in slug_history under one entity_id. Two config items keyed with those two
      // strings are still two unrelated config items: config ids are opaque and never rename,
      // and the dataset's history must not make either one an alias of the other.
      describe('when a config key collides with an entity slug history', () => {
        beforeEach(async () => {
          await entityManager.query(`
            INSERT INTO entitlements (id, data) VALUES
            ('config-user9@example.com', '{"configs": {"dataset-1-renamed": ["download"]}}')
          `);
        });

        it('does not return the grants of the config key matching the other slug', async () => {
          const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, 'dataset-1');
          expect(entitlements).toEqual({});
        });

        it('does not strip the grants of the config key matching the other slug on write', async () => {
          await service.setEntityEntitlements(requestData, EntitlementScope.CONFIGS, 'dataset-1', {
            'config-user1@example.com': [Capability.READ],
          });

          expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, 'dataset-1-renamed')).toEqual({
            'config-user9@example.com': [Capability.DOWNLOAD],
          });
        });

        it('still expands the same pair of slugs in the datasets scope', async () => {
          const entitlements = await service.getEntityEntitlements(requestData, EntitlementScope.DATASETS, 'dataset-1-renamed');
          expect(entitlements).toEqual({
            everyone: [Capability.DOWNLOAD],
            'user1@example.com': [Capability.OBFUSCATE_AS_POINTS, Capability.PREVIEW, Capability.DOWNLOAD],
            'user3@example.com': [Capability.OBFUSCATE_AS_POINTS],
          });
        });
      });
    });
  });

  describe('callEntitlementsEndpoint', () => {
    const originalEndpoint = process.env.ENTITLEMENTS_ENDPOINT;
    let fetchSpy: jest.SpiedFunction<typeof fetch>;

    beforeEach(() => {
      process.env.ENTITLEMENTS_ENDPOINT = 'http://mock-entitlements';
      fetchSpy = jest.spyOn(global, 'fetch');
      // Every test here uses the same token, so a reply cached by one would answer the next.
      resetEntitlementsCache();
    });

    afterEach(() => {
      process.env.ENTITLEMENTS_ENDPOINT = originalEndpoint;
      fetchSpy.mockRestore();
    });

    const ok = (reply: unknown) => ({ ok: true, json: async () => reply }) as Response;
    const downloadGrants = { 'dataset-1': [Capability.DOWNLOAD] };
    const previewGrants = { 'dataset-2': [Capability.PREVIEW] };
    const downloadReply = [downloadGrants];
    const previewReply = [previewGrants];

    // Agreed contract: an array of {slug: capabilities} entries, one per grant — not one flat
    // object. This is what the real external provider replies with. The external contract is
    // scope-agnostic, so the adapted map is wrapped under "datasets" (see ADR-0032).
    it('adapts the array-of-entries reply into a flat entitlements map, wrapped under "datasets"', async () => {
      const remoteReply = [{ 'dataset-1': [Capability.DOWNLOAD] }, { 'dataset-2': [Capability.PREVIEW] }];
      fetchSpy.mockResolvedValue({ ok: true, json: async () => remoteReply } as Response);

      const entitlements = await service.callEntitlementsEndpoint(requestData);
      expect(entitlements).toEqual({
        datasets: { 'dataset-1': [Capability.DOWNLOAD], 'dataset-2': [Capability.PREVIEW] },
        configs: {},
      });
    });

    it('never sends a Plugin token to the external endpoint (docs/adr/0065)', async () => {
      const pluginRequestData = { ...requestData, token: { ...requestData.token!, pluginId: 'zones' } };

      const entitlements = await service.callEntitlementsEndpoint(pluginRequestData);

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(entitlements).toEqual({ datasets: {}, configs: {} });
    });

    it('treats a "__proto__" entry key from the external reply as an ordinary grant, not prototype hijacking', async () => {
      // JSON.parse of raw response text (not a JS object literal, which special-cases a literal
      // `__proto__:` key as setting the object's own prototype rather than creating an own
      // property) — this is what response.json() actually produces for an untrusted HTTP reply.
      const remoteReply = JSON.parse('[{"__proto__": ["read"]}, {"dataset-1": ["download"]}]');
      fetchSpy.mockResolvedValue({ ok: true, json: async () => remoteReply } as Response);

      const entitlements = await service.callEntitlementsEndpoint(requestData);

      expect(entitlements).toEqual({
        datasets: { ['__proto__']: [Capability.READ], 'dataset-1': [Capability.DOWNLOAD] },
        configs: {},
      });
      expect(Object.getPrototypeOf(entitlements.datasets)).toBeNull();
    });

    it('degrades to local entitlements (empty object) when the endpoint responds with an error status', async () => {
      fetchSpy.mockResolvedValue({ ok: false, status: 503, text: async () => 'service unavailable' } as Response);

      const entitlements = await service.callEntitlementsEndpoint(requestData);
      expect(entitlements).toEqual({ datasets: {}, configs: {} });
    });

    it('degrades to local entitlements (empty object) when the fetch itself fails', async () => {
      fetchSpy.mockRejectedValue(new Error('network error'));

      const entitlements = await service.callEntitlementsEndpoint(requestData);
      expect(entitlements).toEqual({ datasets: {}, configs: {} });
    });

    describe('per-token cache', () => {
      const withToken = (raw: string): RequestData => ({ ...requestData, token: { ...mockToken, raw } });

      it('fetches once for sequential calls with the same token, and returns the same grants', async () => {
        fetchSpy.mockResolvedValue(ok(downloadReply));

        const first = await service.callEntitlementsEndpoint(requestData);
        const second = await service.callEntitlementsEndpoint(requestData);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(second).toEqual(first);
      });

      it('fetches once for parallel calls with the same token', async () => {
        fetchSpy.mockResolvedValue(ok(downloadReply));

        const results = await Promise.all([1, 2, 3].map(() => service.callEntitlementsEndpoint(requestData)));

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        for (const result of results) {
          expect(result.datasets).toEqual(downloadGrants);
        }
      });

      it('fetches separately for different tokens, and keeps their grants apart', async () => {
        fetchSpy.mockResolvedValueOnce(ok(downloadReply)).mockResolvedValueOnce(ok(previewReply));

        const first = await service.callEntitlementsEndpoint(withToken('token-a'));
        const second = await service.callEntitlementsEndpoint(withToken('token-b'));

        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(first.datasets).toEqual(downloadGrants);
        expect(second.datasets).toEqual(previewGrants);
      });

      it.each([
        [
          'an error status',
          () => fetchSpy.mockResolvedValue({ ok: false, status: 503, text: async () => 'service unavailable' } as Response),
        ],
        ['a failed fetch', () => fetchSpy.mockRejectedValue(new Error('network error'))],
      ])('does not cache %s', async (_description, mockFailure) => {
        mockFailure();

        await service.callEntitlementsEndpoint(requestData);
        await service.callEntitlementsEndpoint(requestData);

        expect(fetchSpy).toHaveBeenCalledTimes(2);
      });

      it('caches a valid empty reply', async () => {
        fetchSpy.mockResolvedValue(ok([]));

        await service.callEntitlementsEndpoint(requestData);
        const second = await service.callEntitlementsEndpoint(requestData);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(second).toEqual({ datasets: {}, configs: {} });
      });

      it('returns a copy, so changing a result does not change the next hit', async () => {
        fetchSpy.mockResolvedValue(ok(downloadReply));

        const first = await service.callEntitlementsEndpoint(requestData);
        first.datasets!['dataset-2'] = [Capability.PREVIEW];
        first.datasets!['dataset-1']!.push(Capability.PREVIEW);
        const second = await service.callEntitlementsEndpoint(requestData);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(second.datasets).toEqual(downloadGrants);
      });

      it('fetches again after the TTL has passed', async () => {
        fetchSpy.mockResolvedValue(ok(downloadReply));
        // lru-cache measures TTL with performance.now(), not Date.now().
        const start = performance.now();
        const nowSpy = jest.spyOn(performance, 'now').mockReturnValue(start);
        try {
          await service.callEntitlementsEndpoint(requestData);
          nowSpy.mockReturnValue(start + getEntitlementsCacheTtlMs() + 1);
          await service.callEntitlementsEndpoint(requestData);
        } finally {
          nowSpy.mockRestore();
        }

        expect(fetchSpy).toHaveBeenCalledTimes(2);
      });

      it.each(['0', '-1'])('does not cache when ENTITLEMENTS_CACHE_TTL_MS is %s', async ttl => {
        const originalTtl = process.env.ENTITLEMENTS_CACHE_TTL_MS;
        process.env.ENTITLEMENTS_CACHE_TTL_MS = ttl;
        fetchSpy.mockResolvedValue(ok(downloadReply));
        try {
          await service.callEntitlementsEndpoint(requestData);
          await Promise.all([service.callEntitlementsEndpoint(requestData), service.callEntitlementsEndpoint(requestData)]);
        } finally {
          process.env.ENTITLEMENTS_CACHE_TTL_MS = originalTtl;
        }

        expect(fetchSpy).toHaveBeenCalledTimes(3);
      });

      it('keeps a "__proto__" key as an own property of a null-prototype map on a hit', async () => {
        fetchSpy.mockResolvedValue(ok(JSON.parse('[{"__proto__": ["read"]}]')));

        await service.callEntitlementsEndpoint(requestData);
        const hit = await service.callEntitlementsEndpoint(requestData);

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(hit.datasets).toEqual({ ['__proto__']: [Capability.READ] });
        expect(Object.getPrototypeOf(hit.datasets)).toBeNull();
      });

      describe('with the cache-bypass header', () => {
        const originalSecret = process.env.CACHE_BYPASS_SECRET;

        afterEach(() => {
          process.env.CACHE_BYPASS_SECRET = originalSecret;
        });

        it('fetches again although the cache holds the token, and does not overwrite the cached reply', async () => {
          fetchSpy.mockResolvedValueOnce(ok(downloadReply)).mockResolvedValueOnce(ok(previewReply));
          await service.callEntitlementsEndpoint(requestData);

          const bypassed = await inBypassedRequest(() => service.callEntitlementsEndpoint(requestData));
          const hit = await service.callEntitlementsEndpoint(requestData);

          expect(fetchSpy).toHaveBeenCalledTimes(2);
          expect(bypassed.datasets).toEqual(previewGrants);
          expect(hit.datasets).toEqual(downloadGrants);
        });

        it('does not join a fetch still running for the token', async () => {
          fetchSpy.mockResolvedValue(ok(downloadReply));

          await Promise.all([
            service.callEntitlementsEndpoint(requestData),
            inBypassedRequest(() => service.callEntitlementsEndpoint(requestData)),
          ]);

          expect(fetchSpy).toHaveBeenCalledTimes(2);
        });
      });
    });

    describe('when the reply does not match the agreed array-of-entries shape', () => {
      let errorSpy: jest.SpiedFunction<typeof log.error>;

      beforeEach(() => {
        errorSpy = jest.spyOn(log, 'error').mockImplementation(() => undefined);
      });

      afterEach(() => {
        errorSpy.mockRestore();
      });

      it.each([
        ['a flat object instead of an array', { 'jane@example.com': [Capability.DOWNLOAD] }, 'object'],
        ['an array with a non-object entry', ['jane@example.com'], 'array whose entry 0 is not a map of capability lists'],
        [
          'an array with an entry whose value is not an array',
          [{ 'dataset-1': [Capability.DOWNLOAD] }, { user: 'jane@example.com' }],
          'array whose entry 1 is not a map of capability lists',
        ],
        ['a plain string', 'jane@example.com', 'string'],
        ['null', null, 'null'],
      ])('discards the reply and logs its shape, not its content, for %s', async (_description, malformedReply, shape) => {
        fetchSpy.mockResolvedValue({ ok: true, json: async () => malformedReply } as Response);

        const entitlements = await service.callEntitlementsEndpoint(requestData);

        expect(entitlements).toEqual({ datasets: {}, configs: {} });
        expect(errorSpy).toHaveBeenCalledWith('External entitlements endpoint replied in an unexpected shape, discarding its response', {
          shape,
        });
      });

      it('logs the status of an error reply, not its text', async () => {
        fetchSpy.mockResolvedValue(new Response('No entitlements for jane@example.com', { status: 404 }));

        await service.callEntitlementsEndpoint(requestData);

        expect(errorSpy).toHaveBeenCalledWith('Failed to fetch entitlements from external endpoint, degrading to local entitlements only', {
          error: 'status 404',
        });
      });

      it('logs that a reply is not JSON, not its text', async () => {
        fetchSpy.mockResolvedValue(new Response('jane@example.com', { status: 200 }));

        const entitlements = await service.callEntitlementsEndpoint(requestData);

        expect(entitlements).toEqual({ datasets: {}, configs: {} });
        expect(errorSpy).toHaveBeenCalledWith('Failed to fetch entitlements from external endpoint, degrading to local entitlements only', {
          error: 'reply is not valid JSON',
        });
      });

      it('does not cache the discarded reply', async () => {
        fetchSpy.mockResolvedValue(ok(downloadGrants));

        await service.callEntitlementsEndpoint(requestData);
        await service.callEntitlementsEndpoint(requestData);

        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(errorSpy).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('canConfig', () => {
    const configKey = 'test-config-key';
    const privilegedTokens = [
      { isInternalRequest: true, isDataAdmin: false, isSuperAdmin: false },
      { isInternalRequest: false, isDataAdmin: true, isSuperAdmin: false },
      { isInternalRequest: false, isDataAdmin: false, isSuperAdmin: true },
    ];

    describe('READ', () => {
      it('returns false for a non-privileged caller with no capability for the config', () => {
        expect(service.canConfig(requestData, configKey, Capability.READ)).toBe(false);
      });

      it('returns true for a non-privileged caller holding READ for the config', () => {
        const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [Capability.READ] } } };
        expect(service.canConfig(rd, configKey, Capability.READ)).toBe(true);
      });

      it('returns true for a non-privileged caller holding WRITE for the config', () => {
        const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [Capability.WRITE] } } };
        expect(service.canConfig(rd, configKey, Capability.READ)).toBe(true);
      });

      it('returns false for a non-privileged caller holding an unrelated capability only', () => {
        const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [] } } };
        expect(service.canConfig(rd, configKey, Capability.READ)).toBe(false);
      });

      it.each(privilegedTokens)('returns true for a privileged caller regardless of capability', additionalData => {
        const rd = { ...requestData, token: { ...mockToken, ...additionalData }, entitlements: {} };
        expect(service.canConfig(rd, configKey, Capability.READ)).toBe(true);
      });
    });

    describe('WRITE', () => {
      const pluginConfigKey = 'plugin:my-plugin:settings';

      it('returns false for a non-privileged caller with no existing WRITE grant, even for a fresh plugin: id (no self-service first access)', () => {
        expect(service.canConfig(requestData, pluginConfigKey, Capability.WRITE)).toBe(false);
      });

      it('returns true for a non-privileged caller holding an existing WRITE grant on a plugin: id', () => {
        const rd = { ...requestData, entitlements: { datasets: {}, configs: { [pluginConfigKey]: [Capability.WRITE] } } };
        expect(service.canConfig(rd, pluginConfigKey, Capability.WRITE)).toBe(true);
      });

      it('returns false for a non-privileged caller holding READ only', () => {
        const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [Capability.READ] } } };
        expect(service.canConfig(rd, configKey, Capability.WRITE)).toBe(false);
      });

      it('returns false for a non-privileged caller with no grant on a non-plugin config id, even with no row yet', () => {
        expect(service.canConfig(requestData, configKey, Capability.WRITE)).toBe(false);
      });

      it('returns false for a non-privileged caller without WRITE once the config already has any grant', async () => {
        await entityManager.query(`
          INSERT INTO entitlements (id, data) VALUES ('config-other@example.com', '{"configs": {"${configKey}": ["read"]}}')
        `);

        expect(service.canConfig(requestData, configKey, Capability.WRITE)).toBe(false);
      });

      it('returns true for a caller holding WRITE for the config even though other grants already exist', async () => {
        await entityManager.query(`
          INSERT INTO entitlements (id, data) VALUES ('config-other@example.com', '{"configs": {"${configKey}": ["read"]}}')
        `);
        const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [Capability.WRITE] } } };

        expect(service.canConfig(rd, configKey, Capability.WRITE)).toBe(true);
      });

      it('returns false for a non-privileged caller on an existing config with no grants yet', async () => {
        await entityManager.getRepository('JsonStorage').save({ id: configKey, data: { some: 'value' } });

        expect(service.canConfig(requestData, configKey, Capability.WRITE)).toBe(false);
      });

      it('returns true for a privileged caller on an existing config with no grants yet', async () => {
        await entityManager.getRepository('JsonStorage').save({ id: configKey, data: { some: 'value' } });
        const rd = { ...requestData, token: { ...mockToken, isSuperAdmin: true } };

        expect(service.canConfig(rd, configKey, Capability.WRITE)).toBe(true);
      });

      it('returns false for a non-privileged caller on a plugin config id whose value was soft-deleted, even with no grant', async () => {
        const jsonStorageRepo = entityManager.getRepository('JsonStorage');
        await jsonStorageRepo.save({ id: pluginConfigKey, data: { some: 'value' } });
        await jsonStorageRepo.softDelete({ id: pluginConfigKey });

        expect(service.canConfig(requestData, pluginConfigKey, Capability.WRITE)).toBe(false);
      });

      it.each(privilegedTokens)('returns true for a privileged caller regardless of existing grants', async additionalData => {
        await entityManager.query(`
          INSERT INTO entitlements (id, data) VALUES ('config-other@example.com', '{"configs": {"${configKey}": ["read"]}}')
        `);
        const rd = { ...requestData, token: { ...mockToken, ...additionalData }, entitlements: {} };

        expect(service.canConfig(rd, configKey, Capability.WRITE)).toBe(true);
      });
    });
  });

  describe('assertConfig', () => {
    const configKey = 'test-config-key';

    it.each([Capability.READ, Capability.WRITE])('throws a 403 naming %s and the config when the gate denies it', capability => {
      expect(() => service.assertConfig(requestData, configKey, capability)).toThrow(
        expect.objectContaining({ status: 403, message: `User does not have ${capability} entitlement for config ${configKey}` }),
      );
    });

    it('returns when the gate allows it', () => {
      const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [Capability.WRITE] } } };
      expect(() => service.assertConfig(rd, configKey, Capability.WRITE)).not.toThrow();
    });
  });

  describe('getConfigEntitlement', () => {
    const configKey = 'test-config-key';

    beforeEach(async () => {
      // The top-level `beforeEach` already seeds an 'everyone' row (under `datasets`) — merge
      // `configs` into it here rather than inserting a fresh row, which would collide on the
      // primary key.
      await entityManager.query(`
        UPDATE entitlements SET data = data || jsonb_build_object('configs', jsonb_build_object('${configKey}', '["read"]'::jsonb))
        WHERE id = '${EVERYONE}'
      `);
      await entityManager.query(`
        INSERT INTO entitlements (id, data) VALUES
        ('reader@example.com', jsonb_build_object('configs', jsonb_build_object('${configKey}', '["read"]'::jsonb))),
        ('writer@example.com', jsonb_build_object('configs', jsonb_build_object('${configKey}', '["write"]'::jsonb)))
      `);
    });

    it('gives a caller holding only READ their own entry and the EVERYONE entry, not other subjects', async () => {
      const rd = {
        ...requestData,
        token: { ...mockToken, sub: 'reader-id', email: 'reader@example.com' },
        entitlements: { datasets: {}, configs: { [configKey]: [Capability.READ] } },
      };

      await expect(service.getConfigEntitlement(rd, configKey)).resolves.toEqual({
        [EVERYONE]: [Capability.READ],
        'reader@example.com': [Capability.READ],
      });
    });

    it('gives a caller holding WRITE the full grant list, including other subjects', async () => {
      const rd = {
        ...requestData,
        token: { ...mockToken, sub: 'writer-id', email: 'writer@example.com' },
        entitlements: { datasets: {}, configs: { [configKey]: [Capability.WRITE] } },
      };

      await expect(service.getConfigEntitlement(rd, configKey)).resolves.toEqual({
        [EVERYONE]: [Capability.READ],
        'reader@example.com': [Capability.READ],
        'writer@example.com': [Capability.WRITE],
      });
    });

    it('gives a privileged caller the full grant list regardless of their own capability', async () => {
      const rd = { ...requestData, token: { ...mockToken, isSuperAdmin: true }, entitlements: {} };

      await expect(service.getConfigEntitlement(rd, configKey)).resolves.toEqual({
        [EVERYONE]: [Capability.READ],
        'reader@example.com': [Capability.READ],
        'writer@example.com': [Capability.WRITE],
      });
    });

    it('gives a caller covered only by EVERYONE just their EVERYONE-derived entry, not other subjects', async () => {
      const rd = {
        ...requestData,
        token: { ...mockToken, sub: 'bystander-id', email: 'bystander@example.com' },
        entitlements: { datasets: {}, configs: { [configKey]: [Capability.READ] } },
      };

      await expect(service.getConfigEntitlement(rd, configKey)).resolves.toEqual({ [EVERYONE]: [Capability.READ] });
    });
  });

  describe('grantSelfConfigWrite', () => {
    const configKey = 'plugin:my-plugin:settings';
    let callerSubject: string;
    beforeEach(() => {
      callerSubject = getSubject(requestData);
    });

    it("grants WRITE to the caller's own subject for the key", async () => {
      await service.grantSelfConfigWrite(requestData, configKey);

      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual({
        [callerSubject]: [Capability.WRITE],
      });
    });

    it('is idempotent: calling it twice for the same subject/key merges instead of duplicating', async () => {
      await service.grantSelfConfigWrite(requestData, configKey);
      await service.grantSelfConfigWrite(requestData, configKey);

      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual({
        [callerSubject]: [Capability.WRITE],
      });
    });

    it("preserves the caller's existing grants on other keys", async () => {
      await entityManager.query(`
        INSERT INTO entitlements (id, data) VALUES ('${callerSubject}', '{"configs": {"other-key": ["read"]}}')
      `);

      await service.grantSelfConfigWrite(requestData, configKey);

      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, 'other-key')).toEqual({
        [callerSubject]: [Capability.READ],
      });
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual({
        [callerSubject]: [Capability.WRITE],
      });
    });

    // Reproduces a real race: the same subject winning first access on several distinct fresh
    // plugin: ids concurrently (e.g. several PUT /configs/plugin:{pluginId}:{id} requests in
    // flight at once). Each request is its own transaction/connection, all targeting the same
    // EntitlementsEntity row (keyed by subject) but different keys within its `configs` object —
    // a non-atomic read-modify-write (findOneBy + save) loses all but the last writer's key.
    it('does not lose grants when the same subject wins first access on several distinct keys concurrently', async () => {
      const keys = Array.from({ length: 8 }, (_, i) => `plugin:acme:item-${i}`);

      await Promise.all(keys.map(key => service.grantSelfConfigWrite(requestData, key)));

      const [row] = await entityManager.query(`SELECT data->'configs' AS configs FROM entitlements WHERE id = $1`, [callerSubject]);
      expect(row.configs).toEqual(Object.fromEntries(keys.map(key => [key, [Capability.WRITE]])));
    });
  });

  describe('setConfigEntitlement', () => {
    const configKey = 'plugin:my-plugin:settings';

    it('writes the entitlements when the caller already holds WRITE for the config', async () => {
      const rd = { ...requestData, entitlements: { datasets: {}, configs: { [configKey]: [Capability.WRITE] } } };
      const payload = { 'new-user@example.com': [Capability.READ] };

      const result = await service.setConfigEntitlement(rd, configKey, payload);

      expect(result).toEqual(payload);
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual(payload);
    });

    it('rejects and does not write for a non-privileged caller with no existing WRITE grant (no more self-service first access)', async () => {
      const payload = { [getSubject(requestData)]: [Capability.WRITE] };

      await expect(service.setConfigEntitlement(requestData, configKey, payload)).rejects.toMatchObject({ status: 403 });
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual({});
    });

    it('rejects and does not write when the write gate fails', async () => {
      const existingGrants = { 'config-other@example.com': [Capability.READ] };
      await entityManager.query(`
        INSERT INTO entitlements (id, data) VALUES ('config-other@example.com', '{"configs": {"${configKey}": ["read"]}}')
      `);

      await expect(
        service.setConfigEntitlement(requestData, configKey, { 'new-user@example.com': [Capability.READ] }),
      ).rejects.toMatchObject({ status: 403 });
      expect(await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, configKey)).toEqual(existingGrants);
    });
  });

  describe('selectByScope', () => {
    it('returns the configs entries of a Config Kind, excluding unrelated keys', () => {
      const entitlements = {
        datasets: {},
        configs: { 'dashboards:1': [Capability.READ], 'dashboards:2': [Capability.READ], look_and_feel: [Capability.READ] },
      };
      expect(service.selectByScope(entitlements, ConfigKind.DASHBOARDS)).toEqual({
        'dashboards:1': [Capability.READ],
        'dashboards:2': [Capability.READ],
      });
    });

    it.each(['dashboards', 'dashboards:', 'dashboards_1', 'dashboardsettings'])('does not treat %s as a dashboard', key => {
      const entitlements = { datasets: {}, configs: { [key]: [Capability.READ] } };
      expect(service.selectByScope(entitlements, ConfigKind.DASHBOARDS)).toEqual({});
    });

    it('matches a plugin-owned key on its id part, keeping the full key (with prefix) in the result', () => {
      const entitlements = {
        datasets: {},
        configs: {
          'plugin:weather-widget:dashboards:1': [Capability.READ],
          'plugin:weather-widget:dashboards': [Capability.READ],
          'plugin:weather-widget:dashboards:': [Capability.READ],
          'plugin:weather-widget:look_and_feel': [Capability.READ],
          'dashboards:2': [Capability.READ],
        },
      };
      expect(service.selectByScope(entitlements, ConfigKind.DASHBOARDS)).toEqual({
        'plugin:weather-widget:dashboards:1': [Capability.READ],
        'dashboards:2': [Capability.READ],
      });
    });
  });

  describe('config keys colliding with a renamed Dataset slug', () => {
    // Prerequisites:
    // - "dataset-1" fixture is renamed to "dataset-1-renamed" in the top-level beforeEach,
    // - entitlements are under the historical slug.
    // The tests verifies that the configs scope is not affected by that rename,
    // even though the two slugs happen to collide with two config keys.
    beforeEach(async () => {
      await entityManager.query(`
        INSERT INTO entitlements (id, data) VALUES
        ('config-user9@example.com', '{"configs": {"dataset-1-renamed": ["download"]}}')
      `);
    });

    it('does not return another config item grants', async () => {
      const grants = await service.getEntityEntitlements(requestData, EntitlementScope.CONFIGS, 'dataset-1');
      // Nobody holds a grant on config `dataset-1`.
      expect(grants).toEqual({});
    });

    it('does not wipe another config item grants on write', async () => {
      await service.setEntityEntitlements(requestData, EntitlementScope.CONFIGS, 'dataset-1', {
        'config-user1@example.com': [Capability.READ],
      });

      // Asserted against the raw row on purpose: reading back through
      // getEntityEntitlements('dataset-1-renamed') expands the same way and would
      // mask the wipe by surfacing the grant just written under 'dataset-1'.
      const [row] = await entityManager.query(`SELECT data->'configs' AS configs FROM entitlements WHERE id = 'config-user9@example.com'`);
      expect(row.configs).toEqual({ 'dataset-1-renamed': ['download'] });
    });
  });

  describe('enforceDatasetEntitlements', () => {
    it('returns a private Dataset the user has the capability for', async () => {
      const rd = { ...requestData, entitlements: { datasets: { 'dataset-2': [Capability.PREVIEW] }, configs: {} } };
      await expect(service.enforceDatasetEntitlements(rd, ['dataset-2'], Capability.PREVIEW)).resolves.toEqual(['dataset-2']);
    });

    it('throws 403 naming the capability and the Dataset when the user holds another capability only', async () => {
      const rd = { ...requestData, entitlements: { datasets: { 'dataset-2': [Capability.PREVIEW] }, configs: {} } };
      await expect(service.enforceDatasetEntitlements(rd, ['dataset-2'], Capability.DOWNLOAD)).rejects.toMatchObject({
        status: 403,
        message: 'User does not have download entitlement for datasets dataset-2',
      });
    });

    it('throws 403 when any one of the Datasets is not granted', async () => {
      const rd = { ...requestData, entitlements: { datasets: { 'dataset-2': [Capability.DOWNLOAD] }, configs: {} } };
      await expect(service.enforceDatasetEntitlements(rd, ['dataset-2', 'dataset-3'], Capability.DOWNLOAD)).rejects.toMatchObject({
        status: 403,
      });
    });

    it.each([
      { isInternalRequest: true, isDataAdmin: false, isSuperAdmin: false },
      { isInternalRequest: false, isDataAdmin: true, isSuperAdmin: false },
      { isInternalRequest: false, isDataAdmin: false, isSuperAdmin: true },
    ])('needs no grant for internal requests or admins', async additionalData => {
      const rd = { ...requestData, token: { ...mockToken, ...additionalData }, entitlements: {} };
      await expect(service.enforceDatasetEntitlements(rd, ['dataset-2', 'dataset-3'], Capability.DOWNLOAD)).resolves.toEqual([
        'dataset-2',
        'dataset-3',
      ]);
    });

    describe('on a public Dataset', () => {
      beforeEach(async () => {
        // dataset-2 and dataset-3 stay private
        await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-1-renamed' }, { visibility: 'public' });
      });

      it('needs no grant', async () => {
        await expect(service.enforceDatasetEntitlements(requestData, ['dataset-1-renamed'], Capability.DOWNLOAD)).resolves.toEqual([
          'dataset-1-renamed',
        ]);
      });

      it('needs no grant when named by an old slug (docs/adr/0071)', async () => {
        await expect(service.enforceDatasetEntitlements(requestData, ['dataset-1'], Capability.DOWNLOAD)).resolves.toEqual([
          'dataset-1-renamed',
        ]);
      });

      it('still checks the private Datasets named with it', async () => {
        await expect(
          service.enforceDatasetEntitlements(requestData, ['dataset-1-renamed', 'dataset-2'], Capability.DOWNLOAD),
        ).rejects.toMatchObject({ status: 403 });

        const rd = { ...requestData, entitlements: { datasets: { 'dataset-2': [Capability.DOWNLOAD] }, configs: {} } };
        await expect(service.enforceDatasetEntitlements(rd, ['dataset-1-renamed', 'dataset-2'], Capability.DOWNLOAD)).resolves.toEqual([
          'dataset-1-renamed',
          'dataset-2',
        ]);
      });
    });

    it('returns the existing slugs in their requested order, dropping unknown ones', async () => {
      const grants = { 'dataset-2': [Capability.PREVIEW], 'dataset-3': [Capability.PREVIEW] };
      const rd = { ...requestData, entitlements: { datasets: grants, configs: {} } };
      await expect(service.enforceDatasetEntitlements(rd, ['dataset-3', 'non-existent', 'dataset-2'], Capability.PREVIEW)).resolves.toEqual(
        ['dataset-3', 'dataset-2'],
      );
    });

    it('throws 403 on a published private Dataset the user lacks the capability for', async () => {
      await expect(service.enforceDatasetEntitlements(requestData, ['dataset-2'], Capability.DOWNLOAD)).rejects.toMatchObject({
        status: 403,
      });
    });

    it('drops an unpublished private Dataset instead of throwing 403, which would confirm it exists', async () => {
      await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-2' }, { status: IngestionStatus.LOADED });
      await expect(service.enforceDatasetEntitlements(requestData, ['dataset-2'], Capability.DOWNLOAD)).resolves.toEqual([]);
    });

    describe('with requireAll (docs/adr/0073)', () => {
      const grants = { 'dataset-2': [Capability.DOWNLOAD] };

      it('throws 404 on an unknown slug instead of dropping it', async () => {
        const rd = { ...requestData, entitlements: { datasets: grants, configs: {} } };
        await expect(
          service.enforceDatasetEntitlements(rd, ['dataset-2', 'non-existent'], Capability.DOWNLOAD, { requireAll: true }),
        ).rejects.toMatchObject({ status: 404, message: "Resource 'non-existent' not found" });
      });

      it('throws the same 404 on an unpublished Dataset, even one the user is granted', async () => {
        await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-2' }, { status: IngestionStatus.LOADED });
        const rd = { ...requestData, entitlements: { datasets: grants, configs: {} } };
        await expect(
          service.enforceDatasetEntitlements(rd, ['dataset-2'], Capability.DOWNLOAD, { requireAll: true }),
        ).rejects.toMatchObject({
          status: 404,
          message: "Resource 'dataset-2' not found",
        });
      });

      it('returns the current slugs when every Dataset exists', async () => {
        const rd = { ...requestData, entitlements: { datasets: { 'dataset-1-renamed': [Capability.DOWNLOAD], ...grants }, configs: {} } };
        await expect(
          service.enforceDatasetEntitlements(rd, ['dataset-1', 'dataset-2'], Capability.DOWNLOAD, { requireAll: true }),
        ).resolves.toEqual(['dataset-1-renamed', 'dataset-2']);
      });
    });

    it('keeps an unpublished Dataset for a privileged caller', async () => {
      await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-2' }, { status: IngestionStatus.LOADED });
      const rd = { ...requestData, token: { ...mockToken, isDataAdmin: true } };
      await expect(service.enforceDatasetEntitlements(rd, ['dataset-2'], Capability.DOWNLOAD)).resolves.toEqual(['dataset-2']);
    });

    // 'dataset-1' is dataset-1-renamed's old slug (see the top-level beforeEach), docs/adr/0071.
    describe('named by an old slug', () => {
      it('returns the current slug', async () => {
        const rd = { ...requestData, entitlements: { datasets: { 'dataset-1-renamed': [Capability.PREVIEW] }, configs: {} } };
        await expect(service.enforceDatasetEntitlements(rd, ['dataset-1'], Capability.PREVIEW)).resolves.toEqual(['dataset-1-renamed']);
      });

      it('returns a Dataset named by its old and its current slug once, where it was first named', async () => {
        const grants = { 'dataset-1-renamed': [Capability.PREVIEW], 'dataset-2': [Capability.PREVIEW] };
        const rd = { ...requestData, entitlements: { datasets: grants, configs: {} } };
        await expect(
          service.enforceDatasetEntitlements(rd, ['dataset-1', 'dataset-2', 'dataset-1-renamed'], Capability.PREVIEW),
        ).resolves.toEqual(['dataset-1-renamed', 'dataset-2']);
      });

      it('throws 403 on a private Dataset the user may preview but not download', async () => {
        const rd = { ...requestData, entitlements: { datasets: { 'dataset-1-renamed': [Capability.PREVIEW] }, configs: {} } };
        await expect(service.enforceDatasetEntitlements(rd, ['dataset-1'], Capability.DOWNLOAD)).rejects.toMatchObject({
          status: 403,
        });
      });

      it('drops an unpublished Dataset instead of throwing 403', async () => {
        await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-1-renamed' }, { status: IngestionStatus.LOADED });
        await expect(service.enforceDatasetEntitlements(requestData, ['dataset-1'], Capability.DOWNLOAD)).resolves.toEqual([]);
      });
    });
  });

  // dataset-1-renamed (old slug dataset-1), dataset-2 and dataset-3 are private (see the top-level beforeEach).
  describe('assertConfigDatasets', () => {
    const DASHBOARD_ID = 'plugin:dashboards:dashboards:1';
    // Stored, not set on requestData: the check loads the caller's own grants.
    const grant = (datasets: CapabilityGrants) =>
      entityManager.query(`INSERT INTO entitlements (id, data) VALUES ($1, $2::jsonb)`, [mockToken.email, JSON.stringify({ datasets })]);

    // Each takes Access Requests, so a 403 lists it
    beforeEach(() => entityManager.query(`UPDATE datasets SET allow_access_requests = true`));

    it('passes when every private Dataset is granted preview', async () => {
      await grant({ 'dataset-2': [Capability.PREVIEW], 'dataset-3': [Capability.PREVIEW] });
      await expect(
        service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2', 'dataset-3'] }),
      ).resolves.toBeUndefined();
    });

    it('passes on public Datasets with no grant', async () => {
      await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-2' }, { visibility: 'public' });
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2'] })).resolves.toBeUndefined();
    });

    it('passes on a private Dataset granted preview to EVERYONE', async () => {
      await entityManager.query(`UPDATE entitlements SET data = '{"datasets": {"dataset-2": ["preview"]}}' WHERE id = $1`, [EVERYONE]);
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2'] })).resolves.toBeUndefined();
    });

    it('passes on the old slug of a renamed Dataset the user may preview (docs/adr/0071)', async () => {
      await grant({ 'dataset-1-renamed': [Capability.PREVIEW] });
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-1'] })).resolves.toBeUndefined();
    });

    it('throws 403 listing the private Datasets the user may not preview, by current slug', async () => {
      await grant({ 'dataset-2': [Capability.PREVIEW], 'dataset-3': [Capability.DOWNLOAD] });
      await expect(
        service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-1', 'dataset-2', 'dataset-3'] }),
      ).rejects.toMatchObject({
        status: 403,
        extensions: { datasets: ['dataset-1-renamed', 'dataset-3'], has_unavailable_datasets: false },
      });
    });

    it('throws 403 on a private Dataset that takes no Access Requests, but leaves it out of datasets', async () => {
      await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-2' }, { allow_access_requests: false });
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2', 'dataset-3'] })).rejects.toMatchObject(
        {
          status: 403,
          extensions: { datasets: ['dataset-3'], has_unavailable_datasets: false },
        },
      );
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2'] })).rejects.toMatchObject({
        status: 403,
        extensions: { datasets: [], has_unavailable_datasets: false },
      });
    });

    it('throws 403 with no ids for an unpublished Dataset, even a public one', async () => {
      await entityManager
        .getRepository(DatasetEntity)
        .update({ slug: 'dataset-2' }, { visibility: 'public', status: IngestionStatus.LOADED });
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2'] })).rejects.toMatchObject({
        status: 403,
        extensions: { datasets: [], has_unavailable_datasets: true },
      });
    });

    it('throws 403 with no ids for a deleted or unknown Dataset', async () => {
      await grant({ 'dataset-2': [Capability.PREVIEW] });
      await entityManager.getRepository(DatasetEntity).softDelete({ slug: 'dataset-2' });
      await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: ['dataset-2', 'unknown'] })).rejects.toMatchObject({
        status: 403,
        extensions: { datasets: [], has_unavailable_datasets: true },
      });
    });

    it('skips the check for a privileged caller, even on an unpublished Dataset', async () => {
      await entityManager.getRepository(DatasetEntity).update({ slug: 'dataset-2' }, { status: IngestionStatus.LOADED });
      const rd = { ...requestData, token: { ...mockToken, isDataAdmin: true } };
      await expect(service.assertConfigDatasets(rd, DASHBOARD_ID, { datasets: ['dataset-2', 'unknown'] })).resolves.toBeUndefined();
    });

    it.each(['plugin:zones:zones:1', 'theme', 'plugin:dashboards:settings', 'dashboards:'])(
      'does not check %s, which is not a dashboards Config Kind id',
      async configId => {
        await expect(service.assertConfigDatasets(requestData, configId, { datasets: ['dataset-2'] })).resolves.toBeUndefined();
      },
    );

    it('checks a bare dashboards id', async () => {
      await expect(service.assertConfigDatasets(requestData, 'dashboards:1', { datasets: ['dataset-2'] })).rejects.toMatchObject({
        status: 403,
      });
    });

    it.each([null, 'text', {}, { datasets: 'dataset-2' }, { datasets: { 0: 'dataset-2' } }])(
      'passes when the data holds no datasets array: %p',
      async data => {
        await expect(service.assertConfigDatasets(requestData, DASHBOARD_ID, data)).resolves.toBeUndefined();
      },
    );

    it('ignores the entries of datasets that are not strings', async () => {
      await grant({ 'dataset-2': [Capability.PREVIEW] });
      await expect(
        service.assertConfigDatasets(requestData, DASHBOARD_ID, { datasets: [1, null, { slug: 'dataset-3' }, 'dataset-2'] }),
      ).resolves.toBeUndefined();
    });
  });
  describe('configDatasetsDenials', () => {
    const grant = (datasets: CapabilityGrants) =>
      entityManager.query(`INSERT INTO entitlements (id, data) VALUES ($1, $2::jsonb)`, [mockToken.email, JSON.stringify({ datasets })]);

    // Each takes Access Requests, so a denial lists it
    beforeEach(() => entityManager.query(`UPDATE datasets SET allow_access_requests = true`));

    it('maps each blocked dashboard to its denial and leaves out the others', async () => {
      await grant({ 'dataset-2': [Capability.PREVIEW] });
      const denials = await service.configDatasetsDenials(requestData, [
        { id: 'dashboards:1', data: { datasets: ['dataset-2'] } },
        { id: 'dashboards:2', data: { datasets: ['dataset-3', 'unknown'] } },
        { id: 'plugin:zones:zones:1', data: { datasets: ['dataset-3'] } },
      ]);
      expect(denials).toStrictEqual(new Map([['dashboards:2', { datasets: ['dataset-3'], has_unavailable_datasets: true }]]));
    });

    it('looks up the Datasets and loads the grants once for many dashboards', async () => {
      const lookup = jest.spyOn(slugs, 'existingDatasetsByName');
      const grants = jest.spyOn(service, 'getUserEntitlements');
      try {
        await service.configDatasetsDenials(requestData, [
          { id: 'dashboards:1', data: { datasets: ['dataset-2'] } },
          { id: 'dashboards:2', data: { datasets: ['dataset-3'] } },
          { id: 'dashboards:3', data: { datasets: ['dataset-2', 'dataset-3'] } },
        ]);
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(grants).toHaveBeenCalledTimes(1);
      } finally {
        lookup.mockRestore();
        grants.mockRestore();
      }
    });

    it('returns no denials for a privileged caller', async () => {
      const rd = { ...requestData, token: { ...mockToken, isDataAdmin: true } };
      const denials = await service.configDatasetsDenials(rd, [{ id: 'dashboards:1', data: { datasets: ['unknown'] } }]);
      expect(denials.size).toBe(0);
    });
  });
});
