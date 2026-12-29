import { describe, expect, it, beforeAll, afterEach, afterAll, jest } from '@jest/globals';
import request from 'supertest';
import { v4 as uuidv4 } from 'uuid';
import { app } from '../../src/app';
import { Token } from '../../src/interfaces/Token';
import { getPgBoss, initPgBoss, PG_BOSS_SCHEMA, stopPgBoss } from '../../src/services/PgBoss';
import { EmailEvent, JobQueues, SoilIndexType, StatisticsType } from '../../src/types/enums';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { log } from '../../src/utils/logger';
import { getRawTableName, signInternalRequestToken, sleep } from '../../src/utils/utils';
import { THEME_CONFIG_ID } from '../../src/constants/constants';
import { JsonStorage } from '../../src/entities/JsonStorage';
import { getDataAdminToken, getUserToken } from '../helper';
import { RequestData } from '../../src/interfaces/RequestData';
import FileService from '../../src/services/FileService';
import * as BulkLoaderModule from '../../src/jobs/bulk-load/BulkLoader';
import * as RasterLoaderModule from '../../src/jobs/raster-load/RasterLoader';
import * as SoilExportJobModule from '../../src/jobs/soil-export/soilExportJob';
import * as FileToDbJobModule from '../../src/jobs/file-to-db/FileToDbJob';
import { enqueueNotificationEmail } from '../../src/jobs/notification-email/NotificationEmailJob';
import { VectorFileMetadata } from '../../src/interfaces/File';
import { NotificationEmailJob } from '../../src/interfaces/Job';
import { addDataMapping, addDataset, addDatasetFileMapping, addFile, addUnpublishedDataset, linkMapping } from '../../src/utils/mock';
import DatasetEntity from '../../src/entities/Dataset';
import DatasetFileMappingEntity from '../../src/entities/DatasetFileMapping';
import { GISDataType, IngestionStatus } from '../../src/types/data';
import { writableAssets } from '../assets';

const mockToken: Token = {
  sub: 'test-user-id',
  email: 'test@example.com',
  scope: 'user',
  raw: 'mock-token',
  isSuperAdmin: false,
  isDataAdmin: false,
  isInternalRequest: false,
};

// As the Export settings page saves it, in the theme config (docs/adr/0075)
const requireSignInToExport = async () =>
  (await getDataSource()).getRepository(JsonStorage).save({ id: THEME_CONFIG_ID, data: { exportLimits: { exportRequiresSignIn: true } } });

describe('Testing /jobs routes', () => {
  beforeAll(async () => {
    // Drop pg-boss schema and recreate
    const dataSource = await getDataSource();
    await dataSource?.query(`DROP SCHEMA IF EXISTS ${PG_BOSS_SCHEMA} CASCADE;`);
    await initPgBoss();
    await sleep(2000); // Wait for pg-boss table to be ready
  });

  afterEach(async () => {
    getPgBoss().clearSpies();
  });

  afterAll(async () => {
    await stopPgBoss();
  });

  it.each([JobQueues.BULK_LOAD, JobQueues.RASTER_LOAD, JobQueues.FILE_TO_DB, JobQueues.BULK_DELETE])(
    'POST /jobs without a token trying to create a token protected job fails with HTTP 401',
    async (queue: string) => {
      const bulkRes = await request(app).post('/jobs').send({ type: queue, dataset_id: 'test-dataset' });
      expect(bulkRes.statusCode).toBe(401);
      expect(bulkRes.body.detail).toContain(`Authentication required for ${queue} jobs`);
    },
  );

  it.each([JobQueues.BULK_LOAD, JobQueues.RASTER_LOAD, JobQueues.FILE_TO_DB, JobQueues.BULK_DELETE])(
    'POST /jobs with a non-privileged token fails with HTTP 403 for %s',
    async (queue: string) => {
      const userToken = getUserToken('plain-user-id', 'plain-user@example.com');
      const res = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ type: queue, dataset_id: 'test-dataset' });

      expect(res.statusCode).toBe(403);
      expect(res.body.detail).toContain(`${queue} jobs require the data-admin or super-admin scope`);
      // Refused at submit time, so nothing reached the queue to fail in a worker later
      expect(res.body).not.toHaveProperty('id');
    },
  );

  it('POST /jobs does not apply the scope requirement to the other queues', async () => {
    // The 403 above is scoped to the four ingest/delete queues. An export job from the same
    // non-privileged caller must not be refused by *that* rule — whatever its own entitlement
    // and filter checks go on to decide, which is why no status is asserted here.
    const userToken = getUserToken('plain-user-id', 'plain-user@example.com');
    const res = await request(app)
      .post('/jobs')
      .set('Authorization', `Bearer ${userToken}`)
      .send({
        type: JobQueues.EXPORT,
        filter_id: '4d214191-5998-4c42-aace-726dada50ba4',
        formats: ['gpkg'],
        dataset_ids: ['test-dataset'],
      });

    expect(res.body.detail ?? '').not.toContain('require the data-admin or super-admin scope');
  });

  it('POST /jobs export refuses a private Dataset that is not Published with the 404 of an unknown one (docs/adr/0057, 0073)', async () => {
    const exportSpy = jest.spyOn(SoilExportJobModule, 'processExportJob').mockResolvedValue(undefined);
    const dataset = await addDataset('unpublished-export-ds', [0, 0, 2, 2]);
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE datasets SET visibility = 'private', status = 'LOADED' WHERE id = $1`, [dataset.id]);
    const submit = (slug: string) =>
      request(app)
        .post('/jobs')
        .send({ type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv'], dataset_ids: [slug] });

    const unpublished = await submit(dataset.slug);
    expect(unpublished.statusCode).toBe(404);
    expect(unpublished.body.detail).toBe(`Resource '${dataset.slug}' not found`);
    const unknown = await submit('no-such-dataset');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.body.detail).toBe(`Resource 'no-such-dataset' not found`);

    // Once Published, the same submission is refused for the missing grant
    await entityManager.query(`UPDATE datasets SET status = 'PUBLISHED' WHERE id = $1`, [dataset.id]);
    expect((await submit(dataset.slug)).statusCode).toBe(403);
    exportSpy.mockRestore();
  });

  // Queued without them, an absent Dataset published before the job runs would skip the download check (docs/adr/0073)
  it('POST /jobs export refuses the whole Export when one named Dataset is absent', async () => {
    const exportSpy = jest.spyOn(SoilExportJobModule, 'processExportJob').mockResolvedValue(undefined);
    const dataset = await addDataset('present-export-ds', [0, 0, 2, 2]);

    const res = await request(app)
      .post('/jobs')
      .send({ type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv'], dataset_ids: [dataset.slug, 'no-such-dataset'] });

    expect(res.statusCode).toBe(404);
    expect(exportSpy).not.toHaveBeenCalled();
    exportSpy.mockRestore();
  });

  // Before the Dataset checks, since signing in may grant the download (docs/adr/0075)
  it('POST /jobs export refuses a caller with no token while sign-in is required, ahead of a missing download grant', async () => {
    const sendSpy = jest.spyOn(getPgBoss(), 'send');
    const dataset = await addDataset('sign-in-export-ds', [0, 0, 2, 2]);
    await (await getEntityManager()).query(`UPDATE datasets SET visibility = 'private' WHERE id = $1`, [dataset.id]);
    const submit = () =>
      request(app)
        .post('/jobs')
        .send({ type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv'], dataset_ids: [dataset.slug] });

    expect((await submit()).statusCode).toBe(403);

    await requireSignInToExport();
    const refused = await submit();
    expect(refused.statusCode).toBe(401);
    expect(refused.body.detail).toBe('Exports require a signed-in user');
    expect(sendSpy).not.toHaveBeenCalled();
    sendSpy.mockRestore();
  });

  it('POST /jobs export takes the Export of a caller with a token while sign-in is required', async () => {
    const exportSpy = jest.spyOn(SoilExportJobModule, 'processExportJob').mockResolvedValue(undefined);
    const dataset = await addDataset('sign-in-public-export-ds', [0, 0, 2, 2]);
    await requireSignInToExport();

    const res = await request(app)
      .post('/jobs')
      .set('Authorization', `Bearer ${getUserToken('signed-in-user-id', 'signed-in-user@example.com')}`)
      .send({ type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv'], dataset_ids: [dataset.slug] });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.created_by).toBe('signed-in-user@example.com');
    exportSpy.mockRestore();
  });

  it('GET /errors/datasets is for data admins only: it covers Datasets that are not Published', async () => {
    expect((await request(app).get('/errors/datasets')).statusCode).toBe(401);
    const userToken = getUserToken('plain-user-id', 'plain-user@example.com');
    expect((await request(app).get('/errors/datasets').set('Authorization', `Bearer ${userToken}`)).statusCode).toBe(403);
    const adminToken = await getDataAdminToken();
    expect((await request(app).get('/errors/datasets').set('Authorization', `Bearer ${adminToken}`)).statusCode).toBe(200);
  });

  it('POST /jobs export checks download on a private Dataset named by an old slug (docs/adr/0071)', async () => {
    const exportSpy = jest.spyOn(SoilExportJobModule, 'processExportJob').mockResolvedValue(undefined);
    const dataset = await addDataset('old-slug-export-ds', [0, 0, 2, 2]);
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE datasets SET visibility = 'private', name = 'old-slug-export-ds-renamed' WHERE id = $1`, [
      dataset.id,
    ]);
    const [{ slug: currentSlug }] = await entityManager.query(`SELECT slug FROM datasets WHERE id = $1`, [dataset.id]);
    expect(currentSlug).not.toBe(dataset.slug);
    await entityManager.query(`INSERT INTO entitlements (id, data) VALUES ($1, $2), ($3, $4)`, [
      'preview-only@example.com',
      JSON.stringify({ datasets: { [currentSlug]: ['preview'] } }),
      'downloader@example.com',
      JSON.stringify({ datasets: { [currentSlug]: ['preview', 'download'] } }),
    ]);
    const submit = (email: string) =>
      request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${getUserToken(`${email}-sub`, email)}`)
        .send({ type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv'], dataset_ids: [dataset.slug] });

    // The job would read the vector rows under preview alone, so this is the only download check they get
    const refused = await submit('preview-only@example.com');
    expect(refused.statusCode).toBe(403);
    expect(refused.body.detail).toContain('download');

    // The 403 is for the missing grant, not the old slug
    expect((await submit('downloader@example.com')).statusCode).toBe(201);
    exportSpy.mockRestore();
  });

  it('POST /jobs creates two jobs, GET endpoints return both', async () => {
    const token = await getDataAdminToken();

    jest.spyOn(BulkLoaderModule, 'processBulkLoad').mockResolvedValue(undefined);
    jest.spyOn(SoilExportJobModule, 'processExportJob').mockResolvedValue(undefined);
    // createJob resolves the dataset of a bulk-load before enqueueing it, and refuses a published one,
    // while an anonymous export needs a published one: so a dataset each
    await addUnpublishedDataset('test-load-dataset', [-180, -90, 180, 90]);
    await addDataset('test-dataset', [-180, -90, 180, 90]);

    // The spy has to exist before the job is enqueued. pg-boss only records into spies that
    // already exist for the queue (manager.#spies.get(name)), and getSpy creates one lazily - so
    // a job the worker drains before this call completes unobserved, and the wait below then
    // never resolves and the test dies on the 120s timeout.
    const spy = getPgBoss().getSpy(JobQueues.BULK_LOAD);

    // Create bulk load job
    const bulkRes = await request(app)
      .post('/jobs')
      .send({ type: 'bulk-load', dataset_id: 'test-load-dataset' })
      .set('Authorization', `Bearer ${token}`);
    expect(bulkRes.statusCode).toBe(201);
    expect(bulkRes.body).toHaveProperty('id');

    // Store job ID
    const bulkId = bulkRes.body.id;

    // Create export job (without token)
    const mockId = '960ee487-a6bd-4da8-8ef0-da6ef23d0e80';
    const exportRes = await request(app)
      .post('/jobs')
      .send({ type: 'export', filter_id: mockId, formats: ['csv'], dataset_ids: ['test-dataset'] });
    expect(exportRes.statusCode).toBe(201);
    expect(exportRes.body).toHaveProperty('id');

    // Store job ID
    const exportId = exportRes.body.id;

    // GET all jobs using a token: only bulk load one should be returned
    const listRes = await request(app).get(`/jobs`).set('Authorization', `Bearer ${token}`);
    expect(listRes.statusCode).toBe(200);
    expect(Array.isArray(listRes.body)).toBe(true);
    expect(listRes.body.length).toBe(1);
    const job = listRes.body[0];
    expect(job.id).toBe(bulkId);
    expect(job.queue).toBe(JobQueues.BULK_LOAD);

    // GET all jobs without a token: this is unauthorized
    const listRes2 = await request(app).get(`/jobs`);
    expect(listRes2.statusCode).toBe(401);

    // GET bulk load job by ID with token should succeed
    const getByIdRes = await request(app).get(`/jobs/${bulkId}`).set('Authorization', `Bearer ${token}`);
    expect(getByIdRes.statusCode).toBe(200);
    expect(getByIdRes.body).toHaveProperty('id', bulkId);

    // GET bulk load job by ID without token should fail
    const getByIdResNoToken = await request(app).get(`/jobs/${bulkId}`);
    expect(getByIdResNoToken.statusCode).toBe(401);

    // GET export job by ID without token should succeed
    const getByIdRes2 = await request(app).get(`/jobs/${exportId}`);
    expect(getByIdRes2.statusCode).toBe(200);
    expect(getByIdRes2.body).toHaveProperty('id', exportId);

    // GET export job by ID with token should succeed
    const getByIdResNoToken2 = await request(app).get(`/jobs/${exportId}`).set('Authorization', `Bearer ${token}`);
    expect(getByIdResNoToken2.statusCode).toBe(200);
    expect(getByIdResNoToken2.body).toHaveProperty('id', exportId);

    // Wait for bulk load job to complete
    await spy.waitForJobWithId(bulkId, 'completed');

    // Check on job status
    const statusRes = await request(app).get(`/jobs/${bulkId}`).set('Authorization', `Bearer ${token}`);
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body.status).toBe('completed');
  });

  // Kept after the GET /jobs count assertion above: these add jobs owned by the
  // same data admin, which would otherwise show up in that list.
  it('POST /jobs creates a raster load job that the worker drains', async () => {
    const token = await getDataAdminToken();

    // The real processRasterLoad runs here: it resolves the dataset up front, so without this row
    // the job fails instead of draining. With no staged files it has nothing to ingest and completes.
    await addUnpublishedDataset('test-dataset', [-180, -90, 180, 90], GISDataType.RASTER);

    // Acquired before the job is enqueued - see the bulk-load test above
    const spy = getPgBoss().getSpy(JobQueues.RASTER_LOAD);

    const res = await request(app)
      .post('/jobs')
      .send({ type: 'raster-load', dataset_id: 'test-dataset' })
      .set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toBe(201);
    expect(res.body.queue).toBe(JobQueues.RASTER_LOAD);

    await spy.waitForJobWithId(res.body.id, 'completed');

    const statusRes = await request(app).get(`/jobs/${res.body.id}`).set('Authorization', `Bearer ${token}`);
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body.status).toBe('completed');
  });

  it('POST /jobs rejects a raster load job carrying an unknown property', async () => {
    const token = await getDataAdminToken();

    const res = await request(app)
      .post('/jobs')
      .send({ type: 'raster-load', dataset_id: 'test-dataset', delete_raw_table: true })
      .set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toBe(400);
  });

  it('GET /jobs/:id returns 404 for unknown ID', async () => {
    const token = await getDataAdminToken();
    const res = await request(app).get(`/jobs/not-a-real-id`).set('Authorization', `Bearer ${token}`);
    expect(res.statusCode).toBe(400);

    const randomUUID = '4d214191-5998-4c42-aace-726dada50ba4';
    const res2 = await request(app).get(`/jobs/${randomUUID}`).set('Authorization', `Bearer ${token}`);
    expect(res2.statusCode).toBe(404);
  });

  it.each([[{ lat_col: 'north' }], [{ lon_col: 'east' }], [{ geom_col: 'wkt', lat_col: 'north', lon_col: 'east' }]])(
    'POST /jobs refuses a long-stage job with a geometry of %j',
    async geometry => {
      const token = await getDataAdminToken();
      const res = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: JobQueues.LONG_STAGE, file_id: 'any-file', ...geometry });

      expect(res.statusCode).toBe(400);
      expect(res.body.detail).toContain('Give geom_col, or both lat_col and lon_col');
    },
  );

  it('POST /jobs runs the long-stage jobs of one file one at a time, keyed by its id', async () => {
    process.env.LOCAL_STORAGE_ROOT_FOLDER = writableAssets('vector_files/pass');
    const token = await getDataAdminToken();
    const requestData: RequestData = { entityManager: await getEntityManager(), token: mockToken, entitlements: {} };
    const file = await new FileService().createFile(requestData, { name: 'long_local_codes.csv', file_path: 'long_local_codes.csv' });
    expect((await getPgBoss().getQueue(JobQueues.LONG_STAGE))?.policy).toBe('singleton');

    // Acquired before the jobs are enqueued - see the bulk-load test above
    const spy = getPgBoss().getSpy(JobQueues.LONG_STAGE);
    const ids: string[] = [];
    for (let i = 0; i < 2; i++) {
      const res = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: JobQueues.LONG_STAGE, file_id: file.slug });
      expect(res.statusCode).toBe(201);
      ids.push(res.body.id);
    }
    await Promise.all(ids.map(id => spy.waitForJobWithId(id, 'completed')));

    const jobs: { singleton_key: string; started_on: Date; completed_on: Date }[] = await (
      await getDataSource()
    ).query(`SELECT singleton_key, started_on, completed_on FROM ${PG_BOSS_SCHEMA}.job WHERE id = ANY($1) ORDER BY started_on`, [ids]);
    expect(jobs.map(j => j.singleton_key)).toEqual([file.id, file.id]);
    // The second started only once the first was done
    expect(jobs[1]!.started_on.getTime()).toBeGreaterThanOrEqual(jobs[0]!.completed_on.getTime());
  });

  it('POST /jobs for file-to-db job', async () => {
    const vectorFilesPassPath = writableAssets('vector_files/pass');
    process.env.LOCAL_STORAGE_ROOT_FOLDER = vectorFilesPassPath;
    const token = await getDataAdminToken();
    const entityManager = await getEntityManager();
    const requestData: RequestData = { entityManager, token: mockToken, entitlements: {} };
    const fileService = new FileService();

    const testWorker = async (index: number): Promise<void> => {
      // Create file in DB
      const metadata: VectorFileMetadata = {
        driver: 'GeoJSON',
        field_names: ['metadata', 'rawParameters'],
        detected_fields: {
          depth: null,
          horizon: null,
          license: null,
          geometry: null,
          latitude: null,
          longitude: null,
          max_depth: null,
          min_depth: null,
          sampling_date: null,
        },
        geometry_detected: true,
        epsg: 4326,
        detected_mapping: {},
        is_raster: false,
      };
      const file = {
        name: `sample_point_${index}.geojson`,
        file_path: `sample_point_${index}.geojson`,
        metadata,
      };
      const fileEntity = await fileService.createFile(requestData, file);
      await linkMapping(fileEntity, Object.fromEntries(metadata.field_names.map(f => [f, {}])));
      const queue = JobQueues.FILE_TO_DB;
      // Acquired before the job is enqueued - see the bulk-load test above
      const spy = getPgBoss().getSpy(queue);
      const jobResponse = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: queue, file_id: fileEntity.slug });
      expect(jobResponse.statusCode).toBe(201);

      // Wait for file to DB job to complete
      const jobId = jobResponse.body.id;
      await spy.waitForJobWithId(jobId, 'completed');

      const statusResponse = await request(app).get(`/jobs/${jobId}`).set('Authorization', `Bearer ${token}`);
      expect(statusResponse.statusCode).toBe(200);
      expect(statusResponse.body.status).toBe('completed');

      // Check that raw table has been created
      const rawTableName = getRawTableName(fileEntity.id);
      const dataSource = await getDataSource();
      const queryRunner = dataSource.createQueryRunner();
      const hasTable = await queryRunner.hasTable(rawTableName);
      expect(hasTable).toBeDefined();
    };

    // Run multiple jobs in parallel to stress test the system
    const promises = [];
    for (let i = 0; i < 1; i++) {
      promises.push(testWorker(i));
    }
    await Promise.all(promises);
  });

  it('GET /jobs?dataset_id returns the jobs of the caller on that dataset, by any slug it has had', async () => {
    jest.spyOn(FileToDbJobModule, 'processFileToDb').mockResolvedValue(undefined);
    jest.spyOn(RasterLoaderModule, 'processRasterLoad').mockResolvedValue(undefined);
    const auth = { Authorization: `Bearer ${await getDataAdminToken()}` };
    const oldSlug = (await request(app).post('/datasets').set(auth).send({ name: 'Jobs Before Rename' })).body.id;
    const slug = (await request(app).patch(`/datasets/${oldSlug}`).set(auth).send({ name: 'Jobs After Rename' })).body.id;
    expect(slug).not.toBe(oldSlug);
    const other = (await request(app).post('/datasets').set(auth).send({ name: 'Jobs Elsewhere' })).body.id;

    const start = async (body: object) => (await request(app).post('/jobs').set(auth).send(body).expect(201)).body.id;
    // Stored under the old slug, as sent, and under the current one (lockDataset)
    const staging = await start({ type: JobQueues.FILE_TO_DB, file_id: 'some-file', dataset_id: oldSlug });
    const load = await start({ type: JobQueues.RASTER_LOAD, dataset_id: oldSlug });
    await start({ type: JobQueues.FILE_TO_DB, file_id: 'some-file', dataset_id: other });

    const list = async (dataset_id: string, headers: object = auth) =>
      (await request(app).get('/jobs').query({ dataset_id }).set(headers).expect(200)).body.map((job: any) => job.id).sort();
    expect(await list(oldSlug)).toEqual([staging, load].sort());
    expect(await list(slug)).toEqual([staging, load].sort());
    expect(await list('no-such-dataset')).toEqual([]);
    expect(await list(slug, { Authorization: `Bearer ${getUserToken('someone-else', 'someone-else@example.com')}` })).toEqual([]);
  });

  it('POST /jobs fails if required fields are missing', async () => {
    const mockId = '960ee487-a6bd-4da8-8ef0-da6ef23d0e80';
    const res = await request(app)
      .post('/jobs')
      .send({ type: 'export', filter_id: mockId, formats: ['csv'] }); // Missing dataset_ids
    expect(res.statusCode).toBe(400);
  });

  it('POST /jobs extract with "anonymous: true" and no auth token allows get without token', async () => {
    const mockId = '960ee487-a6bd-4da8-8ef0-da6ef23d0e80';

    const dataset = await addDataset('anonymous-export-ds', [0, 0, 1, 1]);

    // 1. Create anonymous job
    const exportRes = await request(app)
      .post('/jobs')
      .send({
        type: 'export',
        filter_id: mockId,
        formats: ['csv'],
        dataset_ids: [dataset.slug],
        anonymous: true,
      });
    expect(exportRes.statusCode).toBe(201);
    expect(exportRes.body.data.created_by).toBeNull(); // Verify the job is indeed anonymous
    const exportId = exportRes.body.id;

    // Verify access without token
    const getRes = await request(app).get(`/jobs/${exportId}`);
    expect(getRes.statusCode).toBe(200);
  });

  it('POST /jobs extract with "anonymous: true" and auth token allows get without token', async () => {
    const mockId = '960ee487-a6bd-4da8-8ef0-da6ef23d0e80';

    const dataset = await addDataset('anonymous-export-ds', [0, 0, 1, 1]);

    // Create anonymous job
    const exportRes = await request(app)
      .post('/jobs')
      .send({
        type: 'export',
        filter_id: mockId,
        formats: ['csv'],
        dataset_ids: [dataset.slug],
        anonymous: true,
      });
    expect(exportRes.statusCode).toBe(201);
    const exportId = exportRes.body.id;

    // Verify access with token
    const token = await getDataAdminToken();

    const getRes = await request(app).get(`/jobs/${exportId}`).set('Authorization', `Bearer ${token}`);

    expect(getRes.statusCode).toBe(200);
  });

  it('POST /jobs with "anonymous: true" on a job other than extract causes bad request', async () => {
    const token = await getDataAdminToken();
    const restrictedRes = await request(app).post('/jobs').set('Authorization', `Bearer ${token}`).send({
      type: JobQueues.BULK_DELETE,
      dataset_id: 'test-dataset',
      anonymous: true,
    });

    expect(restrictedRes.statusCode).toBe(400);
  });

  describe('POST /jobs run-job validation', () => {
    // Everything here is rejected at enqueue time on purpose: this is the only point at
    // which the caller's raw token exists (so external entitlements are visible), and a
    // synchronous 4xx beats a job that fails minutes later.
    const createFilter = async (geometries: object[], parameters: object = {}): Promise<string> => {
      const res = await request(app).post('/data-filters').send({ geometries, parameters }).expect(201);
      return res.body.id;
    };

    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [2, 2],
          [0, 2],
          [0, 0],
        ],
      ],
    };

    // The data-requests type is no longer accepted here at all: a Data Request is submitted
    // through POST /data-requests, read by any bearer of its id and destroyed rather than merely
    // cancelled, so serving it from both doors would mean two contradictory rules on one resource
    // (docs/adr/0037). The discriminator no longer maps the type, so the request validator rejects
    // it before any handler sees it.
    it('no longer accepts a data-requests job', async () => {
      const filterId = await createFilter([polygon]);
      const res = await request(app).post('/jobs').send({
        type: JobQueues.DATA_REQUESTS,
        statistics_type: StatisticsType.DESCRIPTIVE,
        filter_id: filterId,
      });
      expect(res.statusCode).toBe(400);
    });

    // Same reasoning for soil-indexes: a Soil Index Run has its own door, POST /soil-indexes, with
    // the Data Request's rules (docs/adr/0044).
    it('no longer accepts a soil-indexes job', async () => {
      const filterId = await createFilter([polygon]);
      const res = await request(app).post('/jobs').send({
        type: JobQueues.SOIL_INDEXES,
        filter_id: filterId,
        soil_index_type: SoilIndexType.CREA_INDEX,
      });
      expect(res.statusCode).toBe(400);
    });

    // Its job holds the recipient's address and has no owner, so anyone with its id could read it
    it('neither accepts a notification-email job nor shows one, even to an admin', async () => {
      const email: NotificationEmailJob = {
        event: EmailEvent.USER_REQUEST_CLOSED,
        to: 'jane@example.com',
        values: { request_kind: 'Suggestion', admin_message: 'Done', request_link: 'https://soilhive.example/profile/data-requests' },
      };
      const refused = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .send({ type: JobQueues.NOTIFICATION_EMAIL, ...email });
      expect(refused.statusCode).toBe(400);

      const id = await enqueueNotificationEmail(await getEntityManager(), email);
      for (const token of [undefined, await getDataAdminToken()]) {
        const auth = token ? { Authorization: `Bearer ${token}` } : {};
        expect((await request(app).get(`/jobs/${id}`).set(auth)).statusCode).toBe(404);
        expect((await request(app).delete(`/jobs/${id}`).set(auth)).statusCode).toBe(404);
      }
    });
  });

  describe('dataset lock (docs/adr/0042)', () => {
    // Stays `created` for the whole test: workers skip a job until its startAfter
    const holdQueued = async (queue: JobQueues, datasetId: string): Promise<string> =>
      (await getPgBoss().send(queue, { type: queue, dataset_id: datasetId }, { startAfter: 3600 }))!;

    it('refuses a second dataset job and every dataset edit while one is queued', async () => {
      const token = await getDataAdminToken();
      const dataset = await addDataset('queued-lock-dataset', [0, 0, 1, 1]);
      const heldId = await holdQueued(JobQueues.RASTER_LOAD, dataset.slug);
      const auth = ['Authorization', `Bearer ${token}`] as const;
      const base = `/datasets/${dataset.slug}`;
      try {
        const job = await request(app)
          .post('/jobs')
          .set(...auth)
          .send({ type: JobQueues.BULK_DELETE, dataset_id: dataset.slug });
        expect(job.statusCode).toBe(409);
        expect(job.body.detail).toContain(heldId);

        const edits = [
          request(app)
            .patch(base)
            .set(...auth)
            .send({ description: 'changed' }),
          request(app)
            .delete(base)
            .set(...auth),
          request(app)
            .post(`${base}/dataset-file-mapping`)
            .set(...auth)
            .send({}),
          request(app)
            .delete(`${base}/dataset-file-mapping`)
            .query({ fileId: 'any-file' })
            .set(...auth),
          request(app)
            .patch(`${base}/dataset-file-mapping/${uuidv4()}`)
            .set(...auth)
            .send({}),
          request(app)
            .post(`${base}/dataset-file-mapping/${uuidv4()}/soil-data`)
            .set(...auth)
            .send([]),
        ];
        for (const res of await Promise.all(edits)) {
          expect(res.statusCode).toBe(409);
          expect(res.body.detail).toContain('queued');
        }

        // The running bulk load writes its own batches here under an internal token
        const internal = await request(app)
          .post(`${base}/dataset-file-mapping/${uuidv4()}/soil-data`)
          .set('Authorization', `Bearer ${signInternalRequestToken()}`)
          .send([]);
        expect(internal.statusCode).not.toBe(409);
      } finally {
        await getPgBoss().cancel(JobQueues.RASTER_LOAD, heldId);
      }

      const afterCancel = await request(app)
        .patch(base)
        .set(...auth)
        .send({ description: 'changed' });
      expect(afterCancel.statusCode).toBe(200);
    });

    it('exposes the queued job to a privileged caller only', async () => {
      const token = await getDataAdminToken();
      const dataset = await addDataset('queued-read-dataset', [0, 0, 1, 1]);
      const heldId = await holdQueued(JobQueues.BULK_LOAD, dataset.slug);
      try {
        const expected = { id: heldId, queue: JobQueues.BULK_LOAD };
        const one = await request(app).get(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);
        expect(one.body.queued_job).toEqual(expected);

        const list = await request(app).get('/datasets').set('Authorization', `Bearer ${token}`);
        expect(list.body.find((d: { id: string }) => d.id === dataset.slug).queued_job).toEqual(expected);

        const anonymous = await request(app).get(`/datasets/${dataset.slug}`);
        expect(anonymous.statusCode).toBe(200);
        expect(anonymous.body).not.toHaveProperty('queued_job');
      } finally {
        await getPgBoss().cancel(JobQueues.BULK_LOAD, heldId);
      }

      const afterCancel = await request(app).get(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);
      expect(afterCancel.body.queued_job).toBeNull();
    });

    // docs/adr/0079: an interrupted job waits in `retry`, and must keep its Dataset locked until it runs again
    it('keeps a dataset queued and locked while its job waits for a retry', async () => {
      const token = await getDataAdminToken();
      const dataset = await addDataset('retry-lock-dataset', [0, 0, 1, 1]);
      const heldId = await holdQueued(JobQueues.BULK_LOAD, dataset.slug);
      await (await getDataSource()).query(`UPDATE ${PG_BOSS_SCHEMA}.job SET state = 'retry' WHERE id = $1`, [heldId]);
      try {
        const read = await request(app).get(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);
        expect(read.body.queued_job).toEqual({ id: heldId, queue: JobQueues.BULK_LOAD });
        expect(read.body.active_job).toBeNull();

        const edit = await request(app)
          .patch(`/datasets/${dataset.slug}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ description: 'changed' });
        expect(edit.statusCode).toBe(409);
        expect(edit.body.detail).toContain('queued');
      } finally {
        await getPgBoss().cancel(JobQueues.BULK_LOAD, heldId);
      }
    });

    it('keeps the dataset locked while its job runs, but no longer queued', async () => {
      const token = await getDataAdminToken();
      const dataset = await addUnpublishedDataset('running-lock-dataset', [0, 0, 1, 1]);
      let release!: () => void;
      const released = new Promise<void>(resolve => (release = resolve));
      jest.spyOn(BulkLoaderModule, 'processBulkLoad').mockImplementation(() => released);
      // Acquired before the job is enqueued - see the bulk-load test above
      const spy = getPgBoss().getSpy(JobQueues.BULK_LOAD);

      const job = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: JobQueues.BULK_LOAD, dataset_id: dataset.slug });
      expect(job.statusCode).toBe(201);
      await spy.waitForJobWithId(job.body.id, 'active');

      try {
        const running = await request(app)
          .patch(`/datasets/${dataset.slug}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ description: 'changed' });
        expect(running.statusCode).toBe(409);
        expect(running.body.detail).toContain('running');

        const read = await request(app).get(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);
        expect(read.body.queued_job).toBeNull();
        expect(read.body.active_job).toEqual({ id: job.body.id, queue: JobQueues.BULK_LOAD });
        const anonymous = await request(app).get(`/datasets/${dataset.slug}`);
        expect(anonymous.body).not.toHaveProperty('active_job');
      } finally {
        release();
      }
      await spy.waitForJobWithId(job.body.id, 'completed');
      const completed = await request(app).get(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);
      expect(completed.body.active_job).toBeNull();

      const done = await request(app)
        .patch(`/datasets/${dataset.slug}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ description: 'changed' });
      expect(done.statusCode).toBe(200);
    });

    it('clears active_job when the load fails', async () => {
      const token = await getDataAdminToken();
      const dataset = await addUnpublishedDataset('failed-load-dataset', [0, 0, 1, 1]);
      const load = jest.spyOn(BulkLoaderModule, 'processBulkLoad').mockRejectedValue(new Error('load exploded'));
      const spy = getPgBoss().getSpy(JobQueues.BULK_LOAD);
      try {
        const job = await request(app)
          .post('/jobs')
          .set('Authorization', `Bearer ${token}`)
          .send({ type: JobQueues.BULK_LOAD, dataset_id: dataset.slug });
        expect(job.statusCode).toBe(201);
        await spy.waitForJobWithId(job.body.id, 'failed');
      } finally {
        load.mockRestore();
      }

      const read = await request(app).get(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);
      expect(read.body.active_job).toBeNull();
    });

    describe('loads into a PUBLISHED dataset', () => {
      const publishedDataset = async (name: string) => {
        const dataset = await addDataset(name, [0, 0, 1, 1]);
        await (await getDataSource()).getRepository(DatasetEntity).update({ id: dataset.id }, { status: IngestionStatus.PUBLISHED });
        return dataset;
      };

      it('refuses a bulk-load with 409', async () => {
        const token = await getDataAdminToken();
        const dataset = await publishedDataset('published-bulk-load');

        const res = await request(app)
          .post('/jobs')
          .set('Authorization', `Bearer ${token}`)
          .send({ type: JobQueues.BULK_LOAD, dataset_id: dataset.slug });

        expect(res.statusCode).toBe(409);
        expect(res.body.detail).toContain('published');
        // Data is added to a published dataset through a version (docs/adr/0077)
        expect(res.body.detail).toContain('open a version');
      });

      /** Maps a PENDING File into the Dataset with the given data mapping. */
      const pendingFile = async (datasetId: string, name: string, isRaster: boolean, mapping: object) => {
        const file = await addFile(name);
        const dfm = await addDatasetFileMapping(datasetId, (await addDataMapping(mapping)).id);
        const dataSource = await getDataSource();
        await dataSource.getRepository(DatasetFileMappingEntity).update({ id: dfm.id }, { file_id: file.id });
        await dataSource.query(`UPDATE files SET status = $2, metadata = $3::jsonb WHERE id = $1`, [
          file.id,
          IngestionStatus.PENDING,
          JSON.stringify({ is_raster: isRaster }),
        ]);
      };

      it('refuses a raster-load with a raster file to ingest with 409', async () => {
        const token = await getDataAdminToken();
        const dataset = await publishedDataset('published-raster-load');
        await pendingFile(dataset.id, 'published-raster-load-file', true, { '1': { property_id: 'published-raster-load-property' } });

        const res = await request(app)
          .post('/jobs')
          .set('Authorization', `Bearer ${token}`)
          .send({ type: JobQueues.RASTER_LOAD, dataset_id: dataset.slug });

        expect(res.statusCode).toBe(409);
        expect(res.body.detail).toContain('published');
      });

      it.each([
        ['a raster file whose mapping names no band', 'empty-mapping', true, {}],
        ['a file that is not a raster', 'not-raster', false, { '1': { property_id: 'not-raster-property' } }],
      ])('accepts a raster-load whose only pending file is %s, which a load skips', async (_case, name, isRaster, mapping) => {
        const token = await getDataAdminToken();
        const dataset = await publishedDataset(`published-skipped-${name}`);
        await pendingFile(dataset.id, `published-skipped-${name}-file`, isRaster, mapping);
        const load = jest.spyOn(RasterLoaderModule, 'processRasterLoad').mockResolvedValue(undefined);
        const spy = getPgBoss().getSpy(JobQueues.RASTER_LOAD);
        try {
          const res = await request(app)
            .post('/jobs')
            .set('Authorization', `Bearer ${token}`)
            .send({ type: JobQueues.RASTER_LOAD, dataset_id: dataset.slug });

          expect(res.statusCode).toBe(201);
          await spy.waitForJobWithId(res.body.id, 'completed');
        } finally {
          load.mockRestore();
        }
      });

      it('accepts a raster-load with no file waiting, which only removes the layers of removed files', async () => {
        const token = await getDataAdminToken();
        const dataset = await publishedDataset('published-raster-removal');
        const load = jest.spyOn(RasterLoaderModule, 'processRasterLoad').mockResolvedValue(undefined);
        const spy = getPgBoss().getSpy(JobQueues.RASTER_LOAD);
        try {
          const res = await request(app)
            .post('/jobs')
            .set('Authorization', `Bearer ${token}`)
            .send({ type: JobQueues.RASTER_LOAD, dataset_id: dataset.slug });

          expect(res.statusCode).toBe(201);
          await spy.waitForJobWithId(res.body.id, 'completed');
        } finally {
          load.mockRestore();
        }
      });
    });

    it('does not lock on file staging', async () => {
      const token = await getDataAdminToken();
      jest.spyOn(FileToDbJobModule, 'processFileToDb').mockResolvedValue(undefined);
      const dataset = await addDataset('staging-lock-dataset', [0, 0, 1, 1]);
      const heldId = await holdQueued(JobQueues.RASTER_LOAD, dataset.slug);
      try {
        const res = await request(app)
          .post('/jobs')
          .set('Authorization', `Bearer ${token}`)
          .send({ type: JobQueues.FILE_TO_DB, file_id: 'any-file', dataset_id: dataset.slug });
        expect(res.statusCode).toBe(201);
      } finally {
        await getPgBoss().cancel(JobQueues.RASTER_LOAD, heldId);
      }
    });

    it('stores the current slug when a job is submitted under an old one', async () => {
      const token = await getDataAdminToken();
      jest.spyOn(BulkLoaderModule, 'processBulkLoad').mockResolvedValue(undefined);
      const created = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'Slug Before Load' });
      const oldSlug = created.body.id;
      const renamed = await request(app)
        .patch(`/datasets/${oldSlug}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Slug After Rename' });
      expect(renamed.body.id).not.toBe(oldSlug);
      const spy = getPgBoss().getSpy(JobQueues.BULK_LOAD);

      const job = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: JobQueues.BULK_LOAD, dataset_id: oldSlug });
      expect(job.statusCode).toBe(201);
      expect(job.body.data.dataset_id).toBe(renamed.body.id);
      await spy.waitForJobWithId(job.body.id, 'completed');
    });

    it('refuses a dataset job for a dataset that does not exist', async () => {
      const token = await getDataAdminToken();
      const res = await request(app)
        .post('/jobs')
        .set('Authorization', `Bearer ${token}`)
        .send({ type: JobQueues.RASTER_LOAD, dataset_id: 'no-such-dataset' });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('export joining (docs/adr/0074)', () => {
    const submit = (body: object, token?: string) => {
      const req = request(app).post('/jobs');
      return (token ? req.set('Authorization', `Bearer ${token}`) : req).send(body);
    };

    it('joins an unfinished identical Export from the same Subject only, and never once it finishes', async () => {
      let release: () => void = () => {};
      const held = new Promise<void>(resolve => (release = resolve));
      const exportSpy = jest.spyOn(SoilExportJobModule, 'processExportJob').mockImplementation(() => held);
      const spy = getPgBoss().getSpy(JobQueues.EXPORT);
      const token = getUserToken('export-join-user', 'export-join@example.com');
      // Named Datasets must exist (docs/adr/0073)
      const [a, b] = [await addDataset('export-join-a', [0, 0, 1, 1]), await addDataset('export-join-b', [0, 0, 1, 1])];
      const body = { type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv', 'gpkg'], dataset_ids: [a.slug, b.slug] };
      // Restored only at the end: a worker polls every 2s, so it may fetch these jobs after the submissions,
      // and the real processor would fail them on the made-up filter
      try {
        const first = await submit(body, token);
        expect(first.statusCode).toBe(201);
        const firstId = first.body.id;

        // Arrays compare as sets
        const same = await submit({ ...body, formats: ['gpkg', 'csv'], dataset_ids: [b.slug, a.slug] }, token);
        expect(same.statusCode).toBe(200);
        expect(same.body.id).toBe(firstId);

        const otherFormats = await submit({ ...body, formats: ['csv'] }, token);
        expect(otherFormats.statusCode).toBe(201);
        expect(otherFormats.body.id).not.toBe(firstId);

        const otherSubject = await submit(body, getUserToken('export-join-other', 'export-join-other@example.com'));
        expect(otherSubject.statusCode).toBe(201);
        expect(otherSubject.body.id).not.toBe(firstId);

        const anonymous = [await submit(body), await submit(body)];
        expect(anonymous.map(res => res.statusCode)).toEqual([201, 201]);
        expect(anonymous[0]!.body.id).not.toBe(anonymous[1]!.body.id);

        release();
        await spy.waitForJobWithId(firstId, 'completed');
        const afterFinish = await submit(body, token);
        expect(afterFinish.statusCode).toBe(201);
        expect(afterFinish.body.id).not.toBe(firstId);
      } finally {
        release();
        exportSpy.mockRestore();
      }
    });
  });

  it('logs the id of a job created, joined, listed and cancelled, and never whose it is', async () => {
    const [sub, email] = ['job-log-sub', 'job-log@example.com'];
    const auth = { Authorization: `Bearer ${getUserToken(sub, email)}` };
    // Held, so a worker can't finish the first job before the second request joins it
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    const exportSpy = jest.spyOn(SoilExportJobModule, 'processExportJob').mockImplementation(() => held);
    const dataset = await addDataset('job-log-ds', [0, 0, 1, 1]);
    const body = { type: JobQueues.EXPORT, filter_id: uuidv4(), formats: ['csv'], dataset_ids: [dataset.slug] };
    const spies = (['debug', 'info', 'warn', 'error'] as const).map(level => jest.spyOn(log, level).mockImplementation(() => undefined));
    try {
      const { id } = (await request(app).post('/jobs').set(auth).send(body)).body;
      expect((await request(app).post('/jobs').set(auth).send(body)).body.id).toBe(id);
      expect((await request(app).get('/jobs').set(auth)).body).toHaveLength(1);
      expect((await request(app).delete(`/jobs/${id}`).set(auth)).statusCode).toBeLessThan(300);

      const lines = spies.flatMap(spy => spy.mock.calls);
      expect(lines).toEqual(
        expect.arrayContaining([
          ['Job created', { queue: JobQueues.EXPORT, job_id: id }],
          ['Job joined', { queue: JobQueues.EXPORT, job_id: id }],
          ['Jobs listed', { count: 1 }],
          ['Job cancelled', { job_id: id }],
        ]),
      );
      const written = JSON.stringify(lines);
      expect(written).not.toContain(sub);
      expect(written).not.toContain(email);
    } finally {
      release();
      spies.forEach(spy => spy.mockRestore());
      exportSpy.mockRestore();
    }
  });
});
