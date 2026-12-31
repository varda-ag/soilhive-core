import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import request from 'supertest';
import { app } from '../../src/app';
import {
  addCategory,
  addDataset,
  addFile,
  addSoilProperty,
  addSyntheticData,
  addSyntheticIngestionData,
  syntheticDataOptions,
  syntheticIngestionDataOptions,
} from '../../src/utils/mock';
import { getDataSource } from '../../src/utils/data-source';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import FileEntity from '../../src/entities/File';
import RasterLayerEntity from '../../src/entities/RasterLayer';
import { GISDataType } from '../../src/types/data';
import { getDataAdminToken, getUserToken } from '../helper';
import StatusCodes from 'http-status-codes';
import { Capability } from '../../src/types/enums';
import JobService from '../../src/services/JobService';

describe('Testing /datasets routes', () => {
  // Status changes and deletes enqueue an async DAI refresh; pg-boss is not
  // started in this suite, so stub the enqueue (the real queue flow is covered
  // by tests/jobs/refresh-dai-stats)
  let createJobSpy: ReturnType<typeof jest.spyOn>;

  beforeAll(() => {
    createJobSpy = jest.spyOn(JobService.prototype, 'createJob').mockResolvedValue({} as never);
  });

  afterAll(() => {
    createJobSpy.mockRestore();
  });
  describe('GET /datasets', () => {
    it('GET /datasets responds with the list of all available datasets', async () => {
      const s1 = await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['ph'] });
      const s2 = await addSyntheticData({ ...syntheticDataOptions, id: 2, soilPropertyNames: ['oc'] });
      const res = await request(app).get('/datasets');
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(2);
      const ids = res.body.map((item: any) => item.id);
      expect(ids).toContain(s1.dataset.slug);
      expect(ids).toContain(s2.dataset.slug);
    });

    it('GET /datasets/:datasetId responds with the expected dataset', async () => {
      const s1 = await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['ph'] });
      const res = await request(app).get(`/datasets/${s1.dataset.slug}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveProperty('id', s1.dataset.slug);
      expect(res.body).toHaveProperty('visibility', s1.dataset.visibility);
      expect(res.body).toHaveProperty('capabilities', [Capability.PREVIEW, Capability.DOWNLOAD]);
      expect(res.body).toHaveProperty('inferred_properties');
      expect(res.body).toHaveProperty('preprocessing_steps');
      expect(res.body).toHaveProperty('related_resources');
    });

    it('GET /datasets/:datasetId gives an anonymous caller the revision and data update date, but no version or job fields', async () => {
      const s1 = await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['ph'] });
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE datasets SET version_number = 3, data_updated_at = now() WHERE id = $1`, [s1.dataset.id]);

      const res = await request(app).get(`/datasets/${s1.dataset.slug}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveProperty('version_number', 3);
      expect(res.body.data_updated_at).toEqual(expect.any(String));
      expect(res.body).not.toHaveProperty('pending_version');
      expect(res.body).not.toHaveProperty('queued_job');
      expect(res.body).not.toHaveProperty('active_job');
    });

    it('GET /datasets responds with 404 if dataset does not exist', async () => {
      const res = await request(app).get(`/datasets/wrong`);
      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('GET /datasets/:datasetId responds with 301 when using an old slug', async () => {
      const token = await getDataAdminToken();

      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'Redirect Me' });
      const oldSlug = postRes.body.id;

      const patchRes = await request(app)
        .patch(`/datasets/${oldSlug}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Redirect Me Renamed' });
      const newSlug = patchRes.body.id;

      // With the token: a freshly created dataset is PENDING, so only a privileged caller
      // reaches the slug-history redirect at all.
      const res = await request(app).get(`/datasets/${oldSlug}`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.MOVED_PERMANENTLY);
      expect(res.headers.location).toBe(`/datasets/${newSlug}`);

      // Without it, the 301 must not fire: its Location header would otherwise disclose both
      // the existence and the current name of an unpublished dataset.
      const anonRes = await request(app).get(`/datasets/${oldSlug}`);
      expect(anonRes.statusCode).toBe(StatusCodes.NOT_FOUND);
      expect(anonRes.headers.location).toBeUndefined();
    });

    it('GET /datasets hides unpublished datasets from a non-privileged caller', async () => {
      const published = await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['ph'] });
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'Not Published Yet' });
      const unpublishedSlug = postRes.body.id;

      const anonRes = await request(app).get('/datasets');
      expect(anonRes.statusCode).toBe(StatusCodes.OK);
      const anonIds = anonRes.body.map((item: any) => item.id);
      expect(anonIds).toContain(published.dataset.slug);
      expect(anonIds).not.toContain(unpublishedSlug);

      const adminRes = await request(app).get('/datasets').set('Authorization', `Bearer ${token}`);
      expect(adminRes.statusCode).toBe(StatusCodes.OK);
      expect(adminRes.body.map((item: any) => item.id)).toContain(unpublishedSlug);
    });

    it('GET /datasets/:datasetId 404s on an unpublished dataset for a non-privileged caller', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'Hidden From Anon' });
      const slug = postRes.body.id;

      const anonRes = await request(app).get(`/datasets/${slug}`);
      expect(anonRes.statusCode).toBe(StatusCodes.NOT_FOUND);
      // Indistinguishable from a slug that was never issued
      const missingRes = await request(app).get('/datasets/never-existed');
      expect(anonRes.body.detail).toBe(missingRes.body.detail.replace('never-existed', slug));

      const adminRes = await request(app).get(`/datasets/${slug}`).set('Authorization', `Bearer ${token}`);
      expect(adminRes.statusCode).toBe(StatusCodes.OK);
    });
  });

  describe('who created and last edited a Dataset', () => {
    const creator = 'uploader@example.com';
    const editor = 'editor@example.com';

    // Both GETs, as the caller with this Authorization header sees them
    const readBoth = async (slug: string, authorization?: string) => {
      const list = request(app).get('/datasets');
      const one = request(app).get(`/datasets/${slug}`);
      if (authorization) {
        list.set('Authorization', authorization);
        one.set('Authorization', authorization);
      }
      const [listRes, oneRes] = await Promise.all([list, one]);
      expect(listRes.statusCode).toBe(StatusCodes.OK);
      expect(oneRes.statusCode).toBe(StatusCodes.OK);
      return { listed: listRes.body.find((item: { id: string }) => item.id === slug), one: oneRes.body, raw: listRes.text + oneRes.text };
    };

    const addEditedDataset = async (name: string) => {
      const dataset = await addDataset(name, [0, 0, 1, 1]);
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE datasets SET created_by = $2, updated_by = $3 WHERE id = $1`, [dataset.id, creator, editor]);
      return dataset;
    };

    it('leaves created_by and updated_by out for an anonymous caller', async () => {
      const dataset = await addEditedDataset('edited-public');

      const { listed, one, raw } = await readBoth(dataset.slug);

      for (const body of [listed, one]) {
        expect(body).not.toHaveProperty('created_by');
        expect(body).not.toHaveProperty('updated_by');
      }
      expect(raw).not.toContain(creator);
      expect(raw).not.toContain(editor);
    });

    it('leaves them out for a signed-in user, even one granted preview on the private Dataset', async () => {
      const dataset = await addEditedDataset('edited-private');
      const reader = 'reader@example.com';
      await request(app)
        .patch(`/datasets/${dataset.slug}`)
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .send({ visibility: 'private' })
        .expect(StatusCodes.OK);
      await request(app)
        .put(`/datasets/${dataset.slug}/entitlements`)
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .send({ [reader]: [Capability.PREVIEW] })
        .expect(StatusCodes.OK);
      // The PATCH made the data admin its last editor
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE datasets SET updated_by = $2 WHERE id = $1`, [dataset.id, editor]);

      const { listed, one, raw } = await readBoth(dataset.slug, `Bearer ${getUserToken('reader-sub', reader)}`);

      expect(one.capabilities).toEqual([Capability.PREVIEW]);
      for (const body of [listed, one]) {
        expect(body).not.toHaveProperty('created_by');
        expect(body).not.toHaveProperty('updated_by');
      }
      expect(raw).not.toContain(creator);
      expect(raw).not.toContain(editor);
    });

    it('returns them to a data admin', async () => {
      const dataset = await addEditedDataset('edited-for-admins');

      const { listed, one } = await readBoth(dataset.slug, `Bearer ${await getDataAdminToken()}`);

      for (const body of [listed, one]) {
        expect(body).toMatchObject({ created_by: creator, updated_by: editor });
      }
    });
  });

  describe('bbox on GET /datasets', () => {
    const ALASKA = [157, 49, -117.3, 71.5];
    const HAWAII = [-160.5, 18.9, -154.8, 22.2];

    // A Raster Layer stored with `extent`, over a File whose metadata holds `bboxWgs84` when given
    const addRasterLayer = async (datasetId: string, name: string, extent: number[], bboxWgs84?: number[]) => {
      const dataSource = await getDataSource();
      const file = await addFile(name);
      await dataSource
        .getRepository(FileEntity)
        .update(file.id, { metadata: { is_raster: true, ...(bboxWgs84 && { bbox_wgs84: bboxWgs84 }) } as never });
      const property = await addSoilProperty(name, (await addCategory(name)).id);
      return await dataSource.getRepository(RasterLayerEntity).save({
        file_id: file.id,
        dataset_id: datasetId,
        soil_property_id: property.id,
        resolution_m: 250,
        bbox: getPolygonFromBbox(extent),
      });
    };

    it("gives a point Dataset its spatial_extent's corners", async () => {
      await addDataset('bbox_points', [10, 20, 30, 40]);

      const res = await request(app).get('/datasets/bbox_points');
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.bbox).toEqual([10, 20, 30, 40]);
    });

    it('gives a raster Dataset the narrowest bbox around its Files, across the antimeridian', async () => {
      const dataset = await addDataset('bbox_alaska', [-180, 18.9, 180, 71.5], GISDataType.RASTER);
      await addRasterLayer(dataset.id, 'bbox_alaska_file', [-180, 49, 180, 71.5], ALASKA);
      await addRasterLayer(dataset.id, 'bbox_hawaii_file', HAWAII, HAWAII);

      const res = await request(app).get('/datasets/bbox_alaska');
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.bbox).toEqual([157, 18.9, -117.3, 71.5]);
      // The prefilter's band is left as it is
      expect(res.body.spatial_extent.coordinates[0]).toContainEqual([-180, 18.9]);

      const listRes = await request(app).get('/datasets');
      expect(listRes.body.find((d: any) => d.id === 'bbox_alaska').bbox).toEqual([157, 18.9, -117.3, 71.5]);
    });

    it('counts a File probed before bbox_wgs84 existed as its stored band', async () => {
      const dataset = await addDataset('bbox_old_file', [-180, 18.9, 180, 71.5], GISDataType.RASTER);
      await addRasterLayer(dataset.id, 'bbox_old_alaska_file', [-180, 49, 180, 71.5]);
      await addRasterLayer(dataset.id, 'bbox_old_hawaii_file', HAWAII, HAWAII);

      const res = await request(app).get('/datasets/bbox_old_file');
      expect(res.body.bbox).toEqual([-180, 18.9, 180, 71.5]);
    });

    it('leaves out the Files of deleted Raster Layers', async () => {
      const dataset = await addDataset('bbox_deleted_layer', [-180, 18.9, 180, 71.5], GISDataType.RASTER);
      await addRasterLayer(dataset.id, 'bbox_kept_file', [-180, 49, 180, 71.5], ALASKA);
      const deleted = await addRasterLayer(dataset.id, 'bbox_deleted_file', HAWAII, HAWAII);
      await (await getDataSource()).getRepository(RasterLayerEntity).softDelete(deleted.id);

      const res = await request(app).get('/datasets/bbox_deleted_layer');
      expect(res.body.bbox).toEqual(ALASKA);
    });

    it('is null while spatial_extent is', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'No Extent Yet' });

      const res = await request(app).get(`/datasets/${postRes.body.id}`).set('Authorization', `Bearer ${token}`);
      expect(res.body.spatial_extent).toBeNull();
      expect(res.body.bbox).toBeNull();
    });
  });

  describe('POST /datasets', () => {
    it('should create a new dataset successfully (201)', async () => {
      const token = await getDataAdminToken();
      const payload = {
        name: 'New Unique Dataset',
        full_name: 'The Full Name Example',
      };

      const res = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(payload);

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body.name).toBe(payload.name);
      expect(res.body).toHaveProperty('id');
      expect(res.body).toHaveProperty('status');
      expect(res.body).toHaveProperty('created_at');
    });

    it('should create a dataset with preprocessing_steps and related_resources (201)', async () => {
      const token = await getDataAdminToken();
      const payload = {
        name: 'Dataset With Metadata',
        preprocessing_steps: 'Removed outliers using IQR. Normalized units to SI.',
        related_resources: ['https://example.com/paper', 'https://example.com/repo'],
      };

      const res = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(payload);

      expect(res.statusCode).toBe(StatusCodes.CREATED);
      expect(res.body.preprocessing_steps).toBe(payload.preprocessing_steps);
      expect(res.body.related_resources).toEqual(payload.related_resources);
    });

    it('should return 409 Conflict when creating a dataset with an existing name/slug', async () => {
      const token = await getDataAdminToken();
      const existingData = { name: 'duplicate_name' };

      // First creation
      await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(existingData);

      // Attempting to create the same name again
      const res = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(existingData);

      expect(res.statusCode).toBe(StatusCodes.CONFLICT);
    });

    it('should return 400 Bad Request when mandatory "name" is missing', async () => {
      const token = await getDataAdminToken();
      const invalidPayload = { full_name: 'Missing Name' }; // 'name' is required

      const res = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(invalidPayload);

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });
  });

  describe('PATCH /datasets/:datasetId', () => {
    it('should update a dataset successfully (200)', async () => {
      const token = await getDataAdminToken();
      const payload = {
        name: 'name',
        author: 'author',
      };

      // add dataset to update
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(payload);

      const updatePayload = { author: 'Updated Author Name' };

      const res = await request(app).patch(`/datasets/${postRes.body.id}`).set('Authorization', `Bearer ${token}`).send(updatePayload);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.author).toBe(updatePayload.author);
    });

    it('takes whole-number soil_depth bounds and refuses decimals (400)', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'depth-bounds' });
      const patch = (soil_depth: object) =>
        request(app).patch(`/datasets/${postRes.body.id}`).set('Authorization', `Bearer ${token}`).send({ soil_depth });

      const whole = await patch({ min: 0, max: 30 });
      expect(whole.statusCode).toBe(StatusCodes.OK);
      expect(whole.body.soil_depth).toEqual({ min: 0, max: 30 });

      expect((await patch({ min: 0, max: 30.5 })).statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect((await patch({ min: 12.5, max: 30 })).statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('refuses a soil_depth min that is not shallower than its max, or a negative bound (400)', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'depth-order' });
      const patch = (soil_depth: object) =>
        request(app).patch(`/datasets/${postRes.body.id}`).set('Authorization', `Bearer ${token}`).send({ soil_depth });

      const crossed = await patch({ min: 50, max: 20 });
      expect(crossed.statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect(crossed.body.detail).toContain('must be shallower than its max');
      expect((await patch({ min: 30, max: 30 })).statusCode).toBe(StatusCodes.BAD_REQUEST);
      expect((await patch({ min: -10, max: 30 })).statusCode).toBe(StatusCodes.BAD_REQUEST);
      // One bound alone has nothing to compare with
      expect((await patch({ min: 50 })).statusCode).toBe(StatusCodes.OK);

      const created = await request(app)
        .post('/datasets')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'depth-order-on-create', soil_depth: { min: 50, max: 20 } });
      expect(created.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('should update status to PUBLISHED successfully (200)', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'dataset-to-publish' });

      const res = await request(app)
        .patch(`/datasets/${postRes.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'PUBLISHED' });

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.status).toBe('PUBLISHED');
    });

    it('sets data_updated_at when a dataset is published, and not on a metadata edit', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'dataset-data-updated' });
      expect(postRes.body.data_updated_at).toBeNull();

      const published = await request(app)
        .patch(`/datasets/${postRes.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ status: 'PUBLISHED' });
      expect(published.body.data_updated_at).toEqual(expect.any(String));

      const edited = await request(app)
        .patch(`/datasets/${postRes.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ author: 'Edited Author' });
      expect(edited.body.data_updated_at).toBe(published.body.data_updated_at);
      expect(edited.body.updated_at).not.toBe(published.body.updated_at);
    });

    it('should update preprocessing_steps and related_resources via PATCH (200)', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'patchable-metadata' });

      const updatePayload = {
        preprocessing_steps: 'Removed duplicates. Converted depths from cm to m.',
        related_resources: ['https://example.com/source'],
      };

      const res = await request(app).patch(`/datasets/${postRes.body.id}`).set('Authorization', `Bearer ${token}`).send(updatePayload);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body.preprocessing_steps).toBe(updatePayload.preprocessing_steps);
      expect(res.body.related_resources).toEqual(updatePayload.related_resources);
    });

    it('turns allow_access_requests on, keeps it through a PATCH that leaves it out, and returns it from both GETs', async () => {
      const token = await getDataAdminToken();
      const auth = { Authorization: `Bearer ${token}` };
      const postRes = await request(app).post('/datasets').set(auth).send({ name: 'takes-access-requests' });
      expect(postRes.body.allow_access_requests).toBe(false);

      const on = await request(app).patch(`/datasets/${postRes.body.id}`).set(auth).send({ allow_access_requests: true });
      expect(on.statusCode).toBe(StatusCodes.OK);
      expect(on.body.allow_access_requests).toBe(true);
      await request(app).patch(`/datasets/${postRes.body.id}`).set(auth).send({ author: 'Edited Author' }).expect(StatusCodes.OK);

      const one = await request(app).get(`/datasets/${postRes.body.id}`).set(auth).expect(StatusCodes.OK);
      expect(one.body.allow_access_requests).toBe(true);
      const all = await request(app).get('/datasets').set(auth).expect(StatusCodes.OK);
      expect(all.body.find((dataset: { id: string }) => dataset.id === postRes.body.id).allow_access_requests).toBe(true);
    });

    it('returns allow_access_requests to a regular user in the list', async () => {
      const dataset = await addDataset('asks-for-access', [0, 0, 1, 1]);
      await request(app)
        .patch(`/datasets/${dataset.slug}`)
        .set('Authorization', `Bearer ${await getDataAdminToken()}`)
        .send({ visibility: 'private', allow_access_requests: true })
        .expect(StatusCodes.OK);

      const all = await request(app)
        .get('/datasets')
        .set('Authorization', `Bearer ${getUserToken('reader-sub', 'reader@example.com')}`)
        .expect(StatusCodes.OK);
      // The API's `id` is the slug
      expect(all.body.find((listed: { id: string }) => listed.id === dataset.slug)).toMatchObject({
        visibility: 'private',
        allow_access_requests: true,
      });
    });

    it('should reject related_resources containing non-URI values (400)', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'uri-validation-test' });

      const res = await request(app)
        .patch(`/datasets/${postRes.body.id}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ related_resources: ['not-a-url'] });

      expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
    });

    it('should reject status values reserved for background jobs (400)', async () => {
      const token = await getDataAdminToken();
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'dataset-status-guard' });

      for (const forbidden of ['PENDING', 'ONGOING', 'STAGED', 'LOADED', 'ARCHIVED', 'invalid-status']) {
        const res = await request(app)
          .patch(`/datasets/${postRes.body.id}`)
          .set('Authorization', `Bearer ${token}`)
          .send({ status: forbidden });
        expect(res.statusCode).toBe(StatusCodes.BAD_REQUEST);
      }
    });
  });

  describe('DELETE /datasets/:datasetId', () => {
    it('should successfully delete an existing dataset (204)', async () => {
      const token = await getDataAdminToken();

      // 1. Create a dataset to delete
      const createPayload = { name: 'Dataset to be Deleted' };
      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send(createPayload);

      const id = postRes.body.id;

      // 2. Delete the dataset
      const deleteRes = await request(app).delete(`/datasets/${id}`).set('Authorization', `Bearer ${token}`);

      expect(deleteRes.statusCode).toBe(StatusCodes.NO_CONTENT);

      // 3. Verify it is gone (GET should now return 404)
      const getRes = await request(app).get(`/datasets/${id}`);
      expect(getRes.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('should return 404 even if the dataset does not exist', async () => {
      const token = await getDataAdminToken();

      // Attempting to delete a non-existent slug
      const res = await request(app).delete('/datasets/i-do-not-exist').set('Authorization', `Bearer ${token}`);

      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });
    it('should successfully delete a dataset using an old slug after name change (204)', async () => {
      const token = await getDataAdminToken();

      const postRes = await request(app).post('/datasets').set('Authorization', `Bearer ${token}`).send({ name: 'Old Name' });
      const oldId = postRes.body.id;

      await request(app).patch(`/datasets/${oldId}`).set('Authorization', `Bearer ${token}`).send({ name: 'New Name' });

      const deleteRes = await request(app).delete(`/datasets/${oldId}`).set('Authorization', `Bearer ${token}`);
      expect(deleteRes.statusCode).toBe(StatusCodes.NO_CONTENT);

      const getRes = await request(app).get(`/datasets/${oldId}`);
      expect(getRes.statusCode).toBe(StatusCodes.NOT_FOUND);
    });
  });

  describe('GET /datasets/:datasetId/files', () => {
    it('GET /datasets/:datasetId/files responds with 401 if no token has been provided', async () => {
      const data = await addSyntheticData({ ...syntheticDataOptions });
      const res = await request(app).get(`/datasets/${data.dataset.slug}/files`);
      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });

    it('GET /datasets/:datasetId/files responds with 404 if dataset has not been found', async () => {
      const token = await getDataAdminToken();
      const res = await request(app).get(`/datasets/wrong/files`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('Responds with the list of all available dataset files', async () => {
      const token = await getDataAdminToken();
      const { dataset, file } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
      const res = await request(app).get(`/datasets/${dataset.slug}/files`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);
      expect(res.body[0].id).toBe(file.slug);
    });

    it('GET /datasets/:datasetId/files responds even when using an old slug', async () => {
      const token = await getDataAdminToken();
      const data = await addSyntheticData({ ...syntheticDataOptions });
      await request(app).patch(`/datasets/${data.dataset.slug}`).set('Authorization', `Bearer ${token}`).send({ name: 'New name' });
      const res = await request(app).get(`/datasets/${data.dataset.slug}/files`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(0);
    });
  });

  describe('GET /datasets/:datasetId/mappings', () => {
    it('GET /datasets/:datasetId/mappings responds with 401 if no token has been provided', async () => {
      const data = await addSyntheticData({ ...syntheticDataOptions });
      const res = await request(app).get(`/datasets/${data.dataset.slug}/mappings`);
      expect(res.statusCode).toBe(StatusCodes.UNAUTHORIZED);
    });

    it('GET /datasets/:datasetId/mappings responds with 404 if dataset has not been found', async () => {
      const token = await getDataAdminToken();
      const res = await request(app).get(`/datasets/wrong/mappings`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.NOT_FOUND);
    });

    it('Responds with the list of all available dataset mappings', async () => {
      const token = await getDataAdminToken();
      const { dataset, dataMapping } = await addSyntheticIngestionData({ ...syntheticIngestionDataOptions });
      const res = await request(app).get(`/datasets/${dataset.slug}/mappings`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);
      expect(res.body[0].id).toBe(dataMapping.id);
    });

    it('GET /datasets/:datasetId/mappings responds even when using an old slug', async () => {
      const token = await getDataAdminToken();
      const data = await addSyntheticData({ ...syntheticDataOptions });
      await request(app).patch(`/datasets/${data.dataset.slug}`).set('Authorization', `Bearer ${token}`).send({ name: 'New name' });
      const res = await request(app).get(`/datasets/${data.dataset.slug}/mappings`).set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(0);
    });
  });

  describe('GET /epsg', () => {
    it('GET /epsg responds with a list of supported EPSG codes and their names', async () => {
      const res = await request(app).get('/epsg');
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBeGreaterThan(0);
      for (const entry of res.body) {
        expect(typeof entry.code).toBe('number');
        expect(typeof entry.name).toBe('string');
        expect(entry.name.length).toBeGreaterThan(0);
      }
      expect(res.body).toContainEqual({ code: 4326, name: 'WGS 84' });
    });
  });

  describe('GET /datasets/:datasetId/dataset-file-mapping/:datasetFileMappingId/soil-data', () => {
    it('returns records each with a cursor property', async () => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });

      const res = await request(app)
        .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
        .query({ limit: 5 })
        .set('Authorization', `Bearer ${token}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(5);
      for (const record of res.body) {
        expect(typeof record.cursor).toBe('string');
        expect(record.cursor.length).toBeGreaterThan(0);
      }
    });

    it('paginates through all records using cursor without duplicates', async () => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });

      const allRecordIds: number[] = [];
      let cursor: string | undefined;
      let iterations = 0;
      const maxIterations = 10;

      do {
        const res = await request(app)
          .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
          .query({ limit: 5, ...(cursor ? { cursor } : {}) })
          .set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        if (res.body.length === 0) break;
        for (const record of res.body) {
          allRecordIds.push(record.record_id);
        }
        cursor = res.body[res.body.length - 1].cursor;
        iterations++;
      } while (iterations < maxIterations);

      // 20 fixture rows minus invalid data (including sentinel and user dropped) = 6
      expect(allRecordIds.length).toBe(6);
      expect(new Set(allRecordIds).size).toBe(allRecordIds.length);
    });

    it('paginates in sorted order across pages (sort=min_depth)', async () => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });

      const allMinDepths: number[] = [];
      const allRecordIds: number[] = [];
      let cursor: string | undefined;
      let iterations = 0;
      const maxIterations = 10;

      do {
        const res = await request(app)
          .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
          .query({ limit: 5, sort: 'min_depth', ...(cursor ? { cursor } : {}) })
          .set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        if (res.body.length === 0) break;
        for (const record of res.body) {
          allMinDepths.push(record.min_depth);
          allRecordIds.push(record.record_id);
        }
        cursor = res.body[res.body.length - 1].cursor;
        iterations++;
      } while (iterations < maxIterations);

      expect(allRecordIds.length).toBe(6);
      expect(new Set(allRecordIds).size).toBe(allRecordIds.length);
      for (let i = 1; i < allMinDepths.length; i++) {
        expect(allMinDepths[i]).toBeGreaterThanOrEqual(allMinDepths[i - 1]);
      }
    });

    it('paginates in sorted order across pages for computed property columns (sort=bdfiod)', async () => {
      const token = await getDataAdminToken();
      // Uses the real bdfiod config including min_val=0.1. Most records produce
      // a NULL SELECT output (converted value < 0.1) but the cursor still carries
      // the raw sort expression value via the hidden _cursor_bdfiod column,
      // so keyset pagination respects the sort order end to end.
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });

      const allBdfiod: (number | null)[] = [];
      const allRecordIds: number[] = [];
      let cursor: string | undefined;
      let iterations = 0;
      const maxIterations = 10;

      do {
        const res = await request(app)
          .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
          .query({ limit: 5, sort: 'bdfiod', ...(cursor ? { cursor } : {}) })
          .set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        if (res.body.length === 0) break;
        for (const record of res.body) {
          allBdfiod.push(record.bdfiod !== null ? parseFloat(record.bdfiod) : null);
          allRecordIds.push(record.record_id);
        }
        cursor = res.body[res.body.length - 1].cursor;
        iterations++;
      } while (iterations < maxIterations);

      // 20 fixture rows minus invalid data (including sentinel and user dropped) = 6
      expect(allRecordIds.length).toBe(6);
      expect(new Set(allRecordIds).size).toBe(allRecordIds.length);
      // Non-NULL bdfiod values (those within min_val range) must appear in ascending order.
      // NULL values sort last (PostgreSQL NULLS LAST for ASC) and are excluded from the check.
      const nonNullBdfiod = allBdfiod.filter((v): v is number => v !== null);
      for (let i = 1; i < nonNullBdfiod.length; i++) {
        expect(nonNullBdfiod[i]).toBeGreaterThanOrEqual(nonNullBdfiod[i - 1]);
      }
    });

    it('paginates in sorted order across pages for NULL columns (sort=license)', async () => {
      const token = await getDataAdminToken();
      // removed license from column mapping (should be rendered as all NULL)
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
        columnMapping: {
          upper_depth: 'min_depth',
          lower_depth: 'max_depth',
          date: 'sampling_date',
          layer_name: 'horizon',
          bdfi33: {
            property_name: 'Bulk Density',
            procedure_name: 'Fine earth 33kPa',
            conversion_formula: 'x*10',
            original_unit: 'kg/dm3',
            standard_unit: 'mmolc/dm3',
            max_val: 14,
          },
          bdfiod: {
            property_name: 'Bulk Density 2',
            procedure_name: 'Fine earth oven dry',
            conversion_formula: 'x/10',
            original_unit: 'kg/cm3',
            standard_unit: 'mmolc/dm3',
            min_val: 0.1,
          },
          drop_records: [10136, 10137],
        },
      });

      const allLicenses: (number | null)[] = [];
      const allRecordIds: number[] = [];
      let cursor: string | undefined;
      let iterations = 0;
      const maxIterations = 10;

      do {
        const res = await request(app)
          .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
          .query({ limit: 5, sort: 'license', ...(cursor ? { cursor } : {}) })
          .set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.OK);
        if (res.body.length === 0) break;
        for (const record of res.body) {
          allLicenses.push(record.license);
          allRecordIds.push(record.record_id);
        }
        cursor = res.body[res.body.length - 1].cursor;
        iterations++;
      } while (iterations < maxIterations);

      expect(allRecordIds.length).toBe(6);
      expect(new Set(allRecordIds).size).toBe(allRecordIds.length);
      // Column with all nulls will be ignored for sorting, the second order by clause (by record id) prevails.
      const nonNullLicenses = allLicenses.filter(v => v !== null);
      expect(nonNullLicenses.length).toBe(0);
      for (let i = 1; i < allRecordIds.length; i++) {
        expect(allRecordIds[i]).toBeGreaterThanOrEqual(allRecordIds[i - 1]);
      }
    });

    it('returns records with properly formatted depth range', async () => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        columnMapping: {
          depthrange: 'depth',
          date: 'sampling_date',
          licence: 'license',
          layer_name: 'horizon',
          bdfi33: {
            property_name: 'Bulk Density',
            procedure_name: 'Fine earth 33kPa',
            conversion_formula: 'x*10',
            original_unit: 'kg/dm3',
            standard_unit: 'mmolc/dm3',
          },
          bdfiod: {
            property_name: 'Bulk Density 2',
            procedure_name: 'Fine earth oven dry',
            conversion_formula: 'x/10',
            original_unit: 'kg/cm3',
            standard_unit: 'mmolc/dm3',
          },
        },
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });

      const res = await request(app)
        .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`)
        .query({ limit: 5 })
        .set('Authorization', `Bearer ${token}`);

      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(5);
      for (const record of res.body) {
        expect(record.min_depth).toBe(101);
        expect(record.max_depth).toBe(200);
      }
    });
  });

  describe('GET /datasets/:datasetId/dataset-file-mapping/:datasetFileMappingId/soil-data/count', () => {
    it('returns the total record count excluding drop_records', async () => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });
      const res = await request(app)
        .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data/count`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveProperty('count');
      // 20 fixture rows minus invalid data (including sentinel and user dropped) = 6
      expect(res.body.count).toBe(6);
    });
  });

  describe('GET /datasets/:datasetId/dataset-file-mapping/:datasetFileMappingId/soil-data/stats', () => {
    it('returns the expected count of deleted rows in the summary', async () => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 1,
        createTable: true,
        tableRows: 'ALL',
      });
      const res = await request(app)
        .get(`/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data/stats`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.statusCode).toBe(StatusCodes.OK);
      expect(res.body).toHaveProperty('summary');
      expect(res.body).toHaveProperty('cell_deletions');
      expect(res.body).toHaveProperty('modifications');
      expect(res.body).toHaveProperty('row_deletions');
      // Internally deleted rows: 14 + user_deleted rows 2
      expect(res.body.summary.rows_deleted).toBe(16);
    });
  });

  describe('previewing a file that is not STAGED', () => {
    // Only a STAGED file has a raw table: a LOADED one's was dropped by its bulk load, a PENDING one's
    // isn't created yet. All three preview routes read it.
    it.each([
      ['LOADED', 'already loaded'],
      ['PENDING', "hasn't been processed yet"],
    ])('is refused with 409 for a %s file on every preview route', async (status, reason) => {
      const token = await getDataAdminToken();
      const { dataset, datasetFileMapping, file } = await addSyntheticIngestionData({
        ...syntheticIngestionDataOptions,
        id: 2,
        createTable: true,
      });
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE files SET status = $2 WHERE id = $1`, [file.id, status]);

      const base = `/datasets/${dataset.slug}/dataset-file-mapping/${datasetFileMapping.id}/soil-data`;
      for (const path of [`${base}?limit=10`, `${base}/count`, `${base}/stats`]) {
        const res = await request(app).get(path).set('Authorization', `Bearer ${token}`);
        expect(res.statusCode).toBe(StatusCodes.CONFLICT);
        expect(res.body.detail).toContain(reason);
      }
    });
  });
});
