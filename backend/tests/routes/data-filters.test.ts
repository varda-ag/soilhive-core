import { describe, it, expect, beforeAll, jest } from '@jest/globals';
import { IncomingHttpHeaders } from 'http';
import { EntityManager } from 'typeorm';
import request from 'supertest';
import { app } from '../../src/app';
import { FilteredDatasetSummary, FilteredData, FilteredDataset, VectorFilterLayer } from '../../src/interfaces/DatasetFilter';
import { mergeMax, mergeMin } from '../../src/utils/utils';
import { getDataSource } from '../../src/utils/data-source';
import * as RasterUtilsModule from '../../src/utils/raster';
import { addObservations, addProcedure, addRasterData, addSyntheticData, syntheticDataOptions } from '../../src/utils/mock';
import { addRasterFilterData, addRasterFilterMappings, getDataAdminToken, getSuperAdminToken, getUserToken } from '../helper';
import { StatusCodes } from 'http-status-codes';
import { GISDataType, IngestionStatus } from '../../src/types/data';
import * as computeRasterFootprints from '../../src/scripts/computeRasterFootprints';
import { decodeLayer as decodeMvt } from '../mvt';

// addRasterData ingests through the real pipeline — at the production MIN_TILES=256 floor that's 60s+ per call even for
// these tiny fixtures.
(computeRasterFootprints as unknown as { MIN_TILES: number }).MIN_TILES = 16;

const filteringPolygon = {
  coordinates: [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
      [0, 0],
    ],
  ],
  type: 'Polygon',
};

describe('Testing /data-filters routes', () => {
  let superAdminAuthHeader: IncomingHttpHeaders;
  beforeAll(async () => {
    // Get super admin token
    const token = await getSuperAdminToken();
    superAdminAuthHeader = { Authorization: `Bearer ${token}` };
  });

  it.each([
    ['Point', [0, 0], 400],
    [
      'Polygon',
      [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
          [0, 0],
        ],
      ],
      201,
    ],
    [
      'MultiPolygon',
      [
        [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
            [0, 0],
          ],
        ],
      ],
      201,
    ],
  ])('Tests filter geometry type validation', async (type, coordinates, expectedStatus) => {
    const payload = {
      parameters: {},
      geometries: [{ coordinates, type }],
    };
    const res = await request(app).post('/data-filters').send(payload);
    expect(res.statusCode).toBe(expectedStatus);
  });

  it('Filter should be stored in DB', async () => {
    const payload = {
      parameters: {},
      geometries: [filteringPolygon],
    };
    const res = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res.statusCode).toBe(StatusCodes.CREATED);
    const dataSource = await getDataSource();
    const repo = dataSource.getRepository('DataFilterEntity');
    const row = await repo.findOneBy({ id: res.body.id });
    expect(row).toBeTruthy();
  });

  it('Filter geometry should be stored in user_geometries with a join row', async () => {
    const payload = { parameters: {}, geometries: [filteringPolygon] };
    const res = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res.statusCode).toBe(StatusCodes.CREATED);

    const dataSource = await getDataSource();
    const joinRepo = dataSource.getRepository('DataFilterUserGeometryEntity');
    const geomRepo = dataSource.getRepository('UserGeometryEntity');

    const joinRows = await joinRepo.findBy({ data_filter_id: res.body.id });
    expect(joinRows.length).toBe(1);

    const userGeom = await geomRepo.findOneBy({ id: joinRows[0].user_geometry_id });
    expect(userGeom).toBeDefined();
    expect(userGeom!.geom).toBeTruthy();
  });

  it('Two filters with the same geometry share one user_geometries row', async () => {
    const payload = { parameters: {}, geometries: [filteringPolygon] };
    const res1 = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    const res2 = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);

    const dataSource = await getDataSource();
    const joinRepo = dataSource.getRepository('DataFilterUserGeometryEntity');

    const [join1] = await joinRepo.findBy({ data_filter_id: res1.body.id });
    const [join2] = await joinRepo.findBy({ data_filter_id: res2.body.id });

    expect(join1.user_geometry_id).toBe(join2.user_geometry_id);
  });

  it('Repeated filters with a geometry needing validation keep reusing one stored row', async () => {
    // Self-intersecting bowtie: ST_MakeValid canonicalises it, and re-applying
    // ST_MakeValid to its own output changes the byte representation. Before the
    // DO NOTHING upsert this poisoned dedup and the 4th POST failed with a
    // unique violation on geom_hash.
    const bowtie = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [2, 2],
          [2, 0],
          [0, 2],
          [0, 0],
        ],
      ],
    };
    const payload = { parameters: {}, geometries: [bowtie] };

    const geometryIds = new Set<string>();
    const dataSource = await getDataSource();
    const joinRepo = dataSource.getRepository('DataFilterUserGeometryEntity');
    for (let i = 0; i < 4; i++) {
      const res = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
      expect(res.statusCode).toBe(StatusCodes.CREATED);
      const [join] = await joinRepo.findBy({ data_filter_id: res.body.id });
      geometryIds.add(join.user_geometry_id);
    }
    expect(geometryIds.size).toBe(1);
  });

  it('Duplicate geometries in one payload collapse to a single join row', async () => {
    const payload = { parameters: {}, geometries: [filteringPolygon, filteringPolygon] };
    const res = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res.statusCode).toBe(StatusCodes.CREATED);

    const dataSource = await getDataSource();
    const joinRepo = dataSource.getRepository('DataFilterUserGeometryEntity');
    const joinRows = await joinRepo.findBy({ data_filter_id: res.body.id });
    expect(joinRows.length).toBe(1);
  });

  it('Multiple geometries in a filter each get a user_geometries row and join entry', async () => {
    const secondPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [10, 10],
          [11, 10],
          [11, 11],
          [10, 11],
          [10, 10],
        ],
      ],
    };
    const payload = { parameters: {}, geometries: [filteringPolygon, secondPolygon] };
    const res = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res.statusCode).toBe(StatusCodes.CREATED);

    const dataSource = await getDataSource();
    const joinRepo = dataSource.getRepository('DataFilterUserGeometryEntity');

    const joinRows = await joinRepo.findBy({ data_filter_id: res.body.id });
    expect(joinRows.length).toBe(2);

    const ids = joinRows.map((r: any) => r.user_geometry_id);
    expect(new Set(ids).size).toBe(2);
  });

  it('Resubmitting an identical filter returns the same filter ID and stores one row', async () => {
    const payload = {
      parameters: { licenses: ['test_license_1'] },
      geometries: [filteringPolygon],
    };
    const res1 = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    const res2 = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res1.statusCode).toBe(StatusCodes.CREATED);
    expect(res2.statusCode).toBe(StatusCodes.CREATED);
    expect(res2.body.id).toBe(res1.body.id);

    const dataSource = await getDataSource();
    const rows = await dataSource.getRepository('DataFilterEntity').find();
    expect(rows.length).toBe(1);
  });

  it('A dedup hit bumps updated_at (last-used semantics for TTL cleanup)', async () => {
    const payload = { parameters: {}, geometries: [filteringPolygon] };
    const res1 = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    const dataSource = await getDataSource();
    const repo = dataSource.getRepository('DataFilterEntity');
    const before = (await repo.findOneByOrFail({ id: res1.body.id })).updated_at;

    const res2 = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res2.body.id).toBe(res1.body.id);
    const after = (await repo.findOneByOrFail({ id: res1.body.id })).updated_at;
    expect(new Date(after).getTime()).toBeGreaterThan(new Date(before).getTime());
  });

  it('Canonically equivalent submissions dedupe: geometry order, duplicates, and list order are irrelevant', async () => {
    const secondPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [10, 10],
          [11, 10],
          [11, 11],
          [10, 11],
          [10, 10],
        ],
      ],
    };
    const res1 = await request(app)
      .post('/data-filters')
      .set(superAdminAuthHeader)
      .send({ parameters: { licenses: ['a', 'b'] }, geometries: [filteringPolygon, secondPolygon] });
    const res2 = await request(app)
      .post('/data-filters')
      .set(superAdminAuthHeader)
      .send({ parameters: { licenses: ['b', 'a', 'b'] }, geometries: [secondPolygon, filteringPolygon, secondPolygon] });
    expect(res2.body.id).toBe(res1.body.id);
  });

  it('Dedup is scoped per owner: anonymous and authenticated submissions of the same filter stay separate', async () => {
    const payload = { parameters: {}, geometries: [filteringPolygon] };
    const resOwned = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    const resAnon1 = await request(app).post('/data-filters').send(payload);
    const resAnon2 = await request(app).post('/data-filters').send(payload);
    expect(resAnon1.body.id).not.toBe(resOwned.body.id);
    expect(resAnon2.body.id).toBe(resAnon1.body.id);
  });

  it('Filters are owned by the normalized Subject, not the sub (docs/adr/0085)', async () => {
    // Same email in two spellings, two subs: one Subject, so one Filter and one listing
    const first = { Authorization: `Bearer ${getUserToken('filter-owner-sub-a', 'Filter.Owner@Example.com')}` };
    const second = { Authorization: `Bearer ${getUserToken('filter-owner-sub-b', 'filter.owner@example.com')}` };
    const payload = { parameters: { min_depth: 42 }, geometries: [filteringPolygon] };
    const res1 = await request(app).post('/data-filters').set(first).send(payload);
    const res2 = await request(app).post('/data-filters').set(second).send(payload);
    expect(res2.body.id).toBe(res1.body.id);
    const list = await request(app).get('/data-filters').set(second);
    expect(list.statusCode).toBe(StatusCodes.OK);
    expect(list.body.map((filter: { id: string }) => filter.id)).toEqual([res1.body.id]);
  });

  it("Never shows a Filter's owner, which is often an email (docs/adr/0085)", async () => {
    const auth = { Authorization: `Bearer ${getUserToken('filter-hidden-owner-sub', 'Hidden.Owner@Example.com')}` };
    const created = await request(app)
      .post('/data-filters')
      .set(auth)
      .send({ parameters: { min_depth: 43 }, geometries: [filteringPolygon] });
    expect(created.statusCode).toBe(StatusCodes.CREATED);
    expect(created.body).not.toHaveProperty('owner');

    // A Filter id travels in shared links, and this read needs no token
    const anonymous = await request(app).get(`/data-filters/${created.body.id}`);
    expect(anonymous.statusCode).toBe(StatusCodes.OK);
    expect(anonymous.body).not.toHaveProperty('owner');

    const list = await request(app).get('/data-filters').set(auth);
    expect(list.body.map((filter: { id: string }) => filter.id)).toEqual([created.body.id]);
    expect(list.body[0]).not.toHaveProperty('owner');
  });

  it('A null parameter is a different filter from an absent one', async () => {
    // min_depth: null means "layers with no recorded depth"; omitting it means unconstrained
    const resNull = await request(app)
      .post('/data-filters')
      .set(superAdminAuthHeader)
      .send({ parameters: { min_depth: null }, geometries: [filteringPolygon] });
    const resAbsent = await request(app)
      .post('/data-filters')
      .set(superAdminAuthHeader)
      .send({ parameters: {}, geometries: [filteringPolygon] });
    expect(resNull.body.id).not.toBe(resAbsent.body.id);
  });

  it('Invalid geometry should return 400', async () => {
    const payload = {
      parameters: {},
      geometries: [
        {
          type: 'Polygon',
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              // Missing closing coordinate
            ],
          ],
        },
      ],
    };
    const res = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(res.statusCode).toBe(400);
  });

  it('Cannot get owned filters without a token', async () => {
    const res = await request(app).get('/data-filters');
    expect(res.statusCode).toBe(401);
  });

  it('Getting all owned filters', async () => {
    const count = 3;
    for (let i = 0; i < count; i++) {
      // Distinct parameters per iteration: identical submissions would dedupe to one filter
      const payload = {
        parameters: { min_depth: i },
        geometries: [filteringPolygon],
      };
      await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    }
    const res = await request(app).get('/data-filters').set(superAdminAuthHeader);
    expect(res.statusCode).toBe(200);
    expect(res.body.length).toBe(count);
  });

  it('Getting a single filter with and without a token should return expected data', async () => {
    const payload = {
      parameters: {},
      geometries: [filteringPolygon],
    };
    const resWrite = await request(app).post('/data-filters').set(superAdminAuthHeader).send(payload);
    expect(resWrite.statusCode).toBe(StatusCodes.CREATED);
    const id = resWrite.body.id;
    const resReadWithToken = await request(app).get(`/data-filters/${id}`).set(superAdminAuthHeader);
    expect(resReadWithToken.statusCode).toBe(StatusCodes.OK);
    expect(resReadWithToken.body.id).toBe(id);
    const resReadWithoutToken = await request(app).get(`/data-filters/${id}`);
    expect(resReadWithoutToken.statusCode).toBe(StatusCodes.OK);
    expect(resReadWithoutToken.body.id).toBe(id);
  });

  it('Getting a single filter with the wrong ID should return 404', async () => {
    const res = await request(app).get(`/data-filters/078983f9-0d92-46bb-9e7f-70f93b4a94b0`);
    expect(res.statusCode).toBe(404);
  });

  it('Coverage should return some results', async () => {
    const layers = 5;
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: layers, soilPropertyNames: ['prop1', 'prop2'] });
    const payload = {
      parameters: {},
      geometries: [filteringPolygon],
    };
    // Create filter
    const resPost = await request(app).post('/data-filters').send(payload);
    const id = resPost.body.id;
    // Get coverage
    const resCoverage = await request(app).get(`/data-filters/${id}/coverage`);
    const result: FilteredData = resCoverage.body;
    const resultDatasets: FilteredDatasetSummary[] = result.datasets;
    expect(resultDatasets.length).toBe(1);
    expect(resultDatasets[0].name).toBe(dataset.name);
    expect(resultDatasets[0].id).toBe(dataset.slug);
    expect(resultDatasets[0].dataset_layer_count).toBe(layers);
    expect(resultDatasets[0].soil_properties).toContain('prop1');
    expect(resultDatasets[0].soil_properties).toContain('prop2');
    expect(resultDatasets[0].licenses).toContain('test_license_1');
    expect(resultDatasets[0].visibility).toBe('public');
    const resultDatasetIds = resultDatasets.map(r => r.id);
    expect(resultDatasetIds).toContain(dataset.slug);
  });

  it('Coverage runs its filterVector/filterRaster/getRasterCoverage sub-queries on 3 different connections', async () => {
    const mockSelectOverview = jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => table);
    const querySpy = jest.spyOn(EntityManager.prototype, 'query');
    try {
      await addRasterFilterData();
      await addRasterFilterMappings();

      const resPost = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [filteringPolygon] });
      const resCoverage = await request(app).get(`/data-filters/${resPost.body.id}/coverage`);
      expect(resCoverage.statusCode).toBe(StatusCodes.OK);

      const pidCalls = querySpy.mock.calls
        .map((call, i) => ({ sql: call[0], result: querySpy.mock.results[i]! }))
        .filter(call => typeof call.sql === 'string' && call.sql.includes('pg_backend_pid()'));
      const pids = await Promise.all(pidCalls.map(call => (call.result.value as Promise<{ pid: number }[]>).then(rows => rows[0]!.pid)));

      // filterVector, filterRaster and getRasterCoverage each borrow their own connection.
      expect(pids).toHaveLength(3);
      expect(new Set(pids).size).toBe(3);
    } finally {
      querySpy.mockRestore();
      mockSelectOverview.mockRestore();
    }
  });

  it('Coverage should reflect dataset visibility', async () => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: 1 });
    // Flip to private directly via the datasets PATCH endpoint
    const token = await getDataAdminToken();
    await request(app).patch(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`).send({ visibility: 'private' });

    const resPost = await request(app)
      .post('/data-filters')
      .send({ parameters: {}, geometries: [filteringPolygon] });
    const resCoverage = await request(app).get(`/data-filters/${resPost.body.id}/coverage`);
    const resultDatasets: FilteredDatasetSummary[] = resCoverage.body.datasets;

    expect(resultDatasets.length).toBe(1);
    expect(resultDatasets[0].id).toBe(dataset.slug);
    expect(resultDatasets[0].visibility).toBe('private');
  });

  it('Coverage and datasets say which datasets take Access Requests, for the "Access" button (SP-5991)', async () => {
    const { dataset: requestable } = await addSyntheticData({ ...syntheticDataOptions, id: 70, soilPropertyNames: ['prop_requestable'] });
    const { dataset: closed } = await addSyntheticData({ ...syntheticDataOptions, id: 71, soilPropertyNames: ['prop_closed'] });
    const auth = { Authorization: `Bearer ${await getDataAdminToken()}` };
    await request(app)
      .patch(`/datasets/${requestable.slug}`)
      .set(auth)
      .send({ visibility: 'private', allow_access_requests: true })
      .expect(StatusCodes.OK);
    await request(app).patch(`/datasets/${closed.slug}`).set(auth).send({ visibility: 'private' }).expect(StatusCodes.OK);

    // Signed out: the map lists private datasets to everyone
    const resPost = await request(app)
      .post('/data-filters')
      .send({ parameters: {}, geometries: [filteringPolygon] });
    const resCoverage = await request(app).get(`/data-filters/${resPost.body.id}/coverage`).expect(StatusCodes.OK);
    const resDatasets = await request(app).get(`/data-filters/${resPost.body.id}/datasets`).expect(StatusCodes.OK);

    const flagById = (datasets: (FilteredDatasetSummary | FilteredDataset)[]) =>
      Object.fromEntries(datasets.map(ds => [ds.id, ds.allow_access_requests]));
    const expected = { [requestable.slug]: true, [closed.slug]: false };
    expect(flagById((resCoverage.body as FilteredData).datasets)).toEqual(expected);
    expect(flagById(resDatasets.body as FilteredDataset[])).toEqual(expected);
  });

  it('Coverage with a visibility criterion only returns matching datasets', async () => {
    const { dataset: publicDataset } = await addSyntheticData({ ...syntheticDataOptions, id: 50, soilPropertyNames: ['prop_pub'] });
    const { dataset: privateDataset } = await addSyntheticData({ ...syntheticDataOptions, id: 51, soilPropertyNames: ['prop_priv'] });
    const token = await getDataAdminToken();
    await request(app).patch(`/datasets/${privateDataset.slug}`).set('Authorization', `Bearer ${token}`).send({ visibility: 'private' });

    const resPrivate = await request(app)
      .post('/data-filters')
      .send({ parameters: { visibility: 'private' }, geometries: [filteringPolygon] });
    const privateCoverage = await request(app).get(`/data-filters/${resPrivate.body.id}/coverage`);
    const privateDatasets: FilteredDatasetSummary[] = privateCoverage.body.datasets;
    expect(privateDatasets.map(ds => ds.id)).toEqual([privateDataset.slug]);
    expect(privateDatasets[0].visibility).toBe('private');

    const resPublic = await request(app)
      .post('/data-filters')
      .send({ parameters: { visibility: 'public' }, geometries: [filteringPolygon] });
    const publicCoverage = await request(app).get(`/data-filters/${resPublic.body.id}/coverage`);
    expect((publicCoverage.body.datasets as FilteredDatasetSummary[]).map(ds => ds.id)).toEqual([publicDataset.slug]);
  });

  it('Filters differing only in visibility are distinct, identical ones dedupe', async () => {
    const send = (parameters: object) =>
      request(app)
        .post('/data-filters')
        .set(superAdminAuthHeader)
        .send({ parameters, geometries: [filteringPolygon] });
    const resPublic1 = await send({ visibility: 'public' });
    const resPublic2 = await send({ visibility: 'public' });
    const resPrivate = await send({ visibility: 'private' });
    const resAbsent = await send({});
    expect(resPublic2.body.id).toBe(resPublic1.body.id);
    expect(resPrivate.body.id).not.toBe(resPublic1.body.id);
    expect(resAbsent.body.id).not.toBe(resPublic1.body.id);
  });

  it('An invalid visibility value is rejected', async () => {
    const res = await request(app)
      .post('/data-filters')
      .send({ parameters: { visibility: 'internal' }, geometries: [filteringPolygon] });
    expect(res.statusCode).toBe(400);
  });

  it('Coverage should not return data for a deleted dataset', async () => {
    // 1. Prepare a dataset with its observations
    const layers = 5;
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: layers, soilPropertyNames: ['prop1', 'prop2'] });

    // 2. Delete the dataset
    const token = await getDataAdminToken();
    await request(app).delete(`/datasets/${dataset.slug}`).set('Authorization', `Bearer ${token}`);

    // 3. Retrieve coverage
    const payload = {
      parameters: {},
      geometries: [filteringPolygon],
    };
    // Create filter
    const resPost = await request(app).post('/data-filters').send(payload);
    const id = resPost.body.id;
    // Get coverage
    const resCoverage = await request(app).get(`/data-filters/${id}/coverage`);
    const results: FilteredData = resCoverage.body;

    // No data is expected to be returned
    expect(results.datasets.length).toBe(0);
  });

  it('Coverage should return aggregated dataset summaries across multiple geometries', async () => {
    const leftPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [0.5, 0],
          [0.5, 1],
          [0, 1],
          [0, 0],
        ],
      ],
    };
    const rightPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [0.5, 0],
          [1, 0],
          [1, 1],
          [0.5, 1],
          [0.5, 0],
        ],
      ],
    };

    // One feature in each half, 3 depth layers each
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 20,
      featureCoordinates: [
        [0.25, 0.5],
        [0.75, 0.5],
      ],
      depthLayers: 3,
    });

    const payload = { parameters: {}, geometries: [leftPolygon, rightPolygon] };
    const resPost = await request(app).post('/data-filters').send(payload);
    const resCoverage = await request(app).get(`/data-filters/${resPost.body.id}/coverage`);
    const result: FilteredData = resCoverage.body;

    const matches = result.datasets.filter(ds => ds.id === dataset.slug);
    expect(matches.length).toBe(1);
    expect(matches[0].dataset_layer_count).toBe(6); // 3 layers per geometry, summed
  });

  it('geometryOnly=true returns more results than geometryOnly=false when a soil property filter is active', async () => {
    // Dataset A has 'ph', dataset B has 'organic_matter' — both within filteringPolygon
    await addSyntheticData({ ...syntheticDataOptions, id: 30, soilPropertyNames: ['ph'] });
    await addSyntheticData({ ...syntheticDataOptions, id: 31, soilPropertyNames: ['organic_matter'] });

    // Filter restricts to only 'ph' soil property
    const payload = {
      parameters: { soil_properties: ['ph'] },
      geometries: [filteringPolygon],
    };
    const resPost = await request(app).post('/data-filters').send(payload);
    const id = resPost.body.id;

    const resWithFilter = await request(app).get(`/data-filters/${id}/coverage`);
    const resGeometryOnly = await request(app).get(`/data-filters/${id}/coverage?geometryOnly=true`);

    expect(resWithFilter.statusCode).toBe(StatusCodes.OK);
    expect(resGeometryOnly.statusCode).toBe(StatusCodes.OK);

    const withFilter: FilteredData = resWithFilter.body;
    const geometryOnly: FilteredData = resGeometryOnly.body;

    // geometryOnly ignores the soil_properties parameter so it returns all datasets in the geometry
    expect(geometryOnly.datasets.length).toBeGreaterThan(withFilter.datasets.length);

    // The soil-property-filtered result should only include the 'ph' dataset
    const filteredIds = withFilter.datasets.map(ds => ds.id);
    expect(filteredIds.every(id => withFilter.datasets.find(ds => ds.id === id)?.soil_properties?.includes('ph'))).toBe(true);

    // The geometryOnly result should include both datasets
    const geometryOnlyIds = geometryOnly.datasets.map(ds => ds.id);
    const phDataset = geometryOnly.datasets.find(ds => ds.soil_properties?.includes('ph'));
    const omDataset = geometryOnly.datasets.find(ds => ds.soil_properties?.includes('organic_matter'));
    expect(phDataset).toBeDefined();
    expect(omDataset).toBeDefined();
    expect(geometryOnlyIds).toContain(phDataset!.id);
    expect(geometryOnlyIds).toContain(omDataset!.id);
  });

  it('Datasets endpoint returns an array', async () => {
    const payload = { parameters: {}, geometries: [filteringPolygon] };
    const resPost = await request(app).post('/data-filters').send(payload);
    const resDatasets = await request(app).get(`/data-filters/${resPost.body.id}/datasets`);
    expect(resDatasets.statusCode).toBe(200);
    expect(Array.isArray(resDatasets.body)).toBe(true);
  });

  it('Datasets should return same datasets as coverage', async () => {
    for (let i = 0; i < 5; i++) {
      await addSyntheticData({ ...syntheticDataOptions, id: i, soilPropertyNames: [`${i}`] });
    }
    const payload = {
      parameters: {},
      geometries: [filteringPolygon],
    };
    // Create filter
    const resPost = await request(app).post('/data-filters').send(payload);
    const id = resPost.body.id;
    // Get datasets
    const resDatasets = await request(app).get(`/data-filters/${id}/datasets`);
    const resultDatasets: FilteredDataset[] = resDatasets.body;
    // Get coverage
    const resCoverage = await request(app).get(`/data-filters/${id}/coverage`);
    const resultCoverage: FilteredData = resCoverage.body;
    const coverageDatasets: FilteredDatasetSummary[] = resultCoverage.datasets;
    expect(resultDatasets.length).toBe(coverageDatasets.length);
    expect(resultDatasets.map(ds => ds.id).sort()).toEqual(coverageDatasets.map(ds => ds.id).sort());
    expect(resultDatasets.map(ds => ds.name).sort()).toEqual(coverageDatasets.map(ds => ds.name).sort());
    expect(resultDatasets.map(ds => ds.data_type).sort()).toEqual(coverageDatasets.map(ds => ds.data_type).sort());
  });

  it('Datasets should not include datasets outside the geometry', async () => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, id: 99, spatial_extent: [10, 10, 11, 11] });
    const payload = { parameters: {}, geometries: [filteringPolygon] };
    const resPost = await request(app).post('/data-filters').send(payload);
    const resDatasets = await request(app).get(`/data-filters/${resPost.body.id}/datasets`);
    expect(resDatasets.statusCode).toBe(StatusCodes.OK);
    const ids = (resDatasets.body as FilteredDataset[]).map(ds => ds.id);
    expect(ids).not.toContain(dataset.slug);
  });

  it('Datasets endpoint includes visibility and allow_access_requests for raster datasets', async () => {
    const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'private' });
    const dataSource = await getDataSource();
    await dataSource.query(`UPDATE datasets SET allow_access_requests = true WHERE id = $1`, [layer.dataset_id]);
    const rasterPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [-82, -35],
          [-82, -33],
          [-80, -33],
          [-80, -35],
          [-82, -35],
        ],
      ],
    };
    const resPost = await request(app)
      .post('/data-filters')
      .send({ parameters: {}, geometries: [rasterPolygon] });
    const resDatasets = await request(app).get(`/data-filters/${resPost.body.id}/datasets`);
    const datasets: FilteredDataset[] = resDatasets.body;

    expect(datasets.length).toBeGreaterThan(0);
    expect(datasets.every(ds => ds.data_type === 'raster')).toBe(true);
    datasets.forEach(ds => expect(ds.visibility).toBe('private'));
    datasets.forEach(ds => expect(ds.allow_access_requests).toBe(true));
  });

  describe('LOADED datasets', () => {
    // A dataset's id mapped to the status the response gives it
    const statusById = (datasets: { id: string; status: string }[]) => Object.fromEntries(datasets.map(ds => [ds.id, ds.status]));

    it('coverage and datasets show an admin LOADED datasets with their status, and everyone else PUBLISHED ones only', async () => {
      const { dataset: published } = await addSyntheticData({ ...syntheticDataOptions, id: 60, soilPropertyNames: ['prop_published'] });
      const { dataset: loaded } = await addSyntheticData({ ...syntheticDataOptions, id: 61, soilPropertyNames: ['prop_loaded'] });
      // A first load may have left a PENDING or STAGED dataset half-loaded: nobody is shown it
      const { dataset: pending } = await addSyntheticData({ ...syntheticDataOptions, id: 62, soilPropertyNames: ['prop_pending'] });
      const dataSource = await getDataSource();
      await dataSource.query(`UPDATE datasets SET status = $2 WHERE id = $1`, [loaded.id, IngestionStatus.LOADED]);
      await dataSource.query(`UPDATE datasets SET status = $2 WHERE id = $1`, [pending.id, IngestionStatus.PENDING]);
      const { body: filter } = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [filteringPolygon] });
      const admin = { Authorization: `Bearer ${await getDataAdminToken()}` };
      const everyone = { [published.slug]: IngestionStatus.PUBLISHED };
      const admins = { [published.slug]: IngestionStatus.PUBLISHED, [loaded.slug]: IngestionStatus.LOADED };

      const anonymousCoverage = await request(app).get(`/data-filters/${filter.id}/coverage`);
      expect(statusById(anonymousCoverage.body.datasets)).toEqual(everyone);
      const anonymousDatasets = await request(app).get(`/data-filters/${filter.id}/datasets`);
      expect(statusById(anonymousDatasets.body)).toEqual(everyone);

      const adminCoverage = await request(app).get(`/data-filters/${filter.id}/coverage`).set(admin);
      expect(statusById(adminCoverage.body.datasets)).toEqual(admins);
      const adminDatasets = await request(app).get(`/data-filters/${filter.id}/datasets`).set(admin);
      expect(statusById(adminDatasets.body)).toEqual(admins);

      // Asked again after the admin, so the admin's cached result is there to be served: it isn't
      const anonymousAgain = await request(app).get(`/data-filters/${filter.id}/coverage`);
      expect(statusById(anonymousAgain.body.datasets)).toEqual(everyone);
    });

    it('coverage and datasets show an admin a LOADED raster dataset, and nobody else', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.LOADED });
      const rasterPolygon = {
        type: 'Polygon',
        coordinates: [
          [
            [-82, -35],
            [-82, -33],
            [-80, -33],
            [-80, -35],
            [-82, -35],
          ],
        ],
      };
      const { body: filter } = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [rasterPolygon] });
      const admin = { Authorization: `Bearer ${await getDataAdminToken()}` };

      const anonymousCoverage = await request(app).get(`/data-filters/${filter.id}/coverage`);
      expect(statusById(anonymousCoverage.body.datasets)).toEqual({});
      const adminCoverage = await request(app).get(`/data-filters/${filter.id}/coverage`).set(admin);
      expect(statusById(adminCoverage.body.datasets)).toEqual({ [layer.dataset.slug]: IngestionStatus.LOADED });
      const adminDatasets = await request(app).get(`/data-filters/${filter.id}/datasets`).set(admin);
      expect(statusById(adminDatasets.body)).toEqual({ [layer.dataset.slug]: IngestionStatus.LOADED });
    });
  });

  describe('GET /data-filters/{filterId}/layers', () => {
    // Covers the default raster fixture's valid pixels
    const rasterPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [-82, -35],
          [-82, -33],
          [-80, -33],
          [-80, -35],
          [-82, -35],
        ],
      ],
    };
    // The Dataset, and the procedure of all its Observations
    const addVectorData = (id: number, featureGeometryType: GISDataType, overrides: object = {}) =>
      addSyntheticData({
        ...syntheticDataOptions,
        id,
        featureGeometryType,
        spatial_extent: [-81.5, -34.5, -81, -34],
        soilPropertyNames: [`prop_${id}`],
        ...overrides,
      }).then(({ dataset, procedure }) => ({ dataset, procedure: procedure!.slug }));
    const addVectorDataset = async (id: number, featureGeometryType: GISDataType, overrides: object = {}) =>
      (await addVectorData(id, featureGeometryType, overrides)).dataset;
    const postFilter = async (parameters: object = {}, geometries: object[] = [rasterPolygon]) =>
      (await request(app).post('/data-filters').send({ parameters, geometries })).body.id as string;
    type VectorRecord = Pick<
      VectorFilterLayer,
      'dataset_id' | 'soil_property' | 'min_depth' | 'max_depth' | 'min_sampling_date' | 'max_sampling_date'
    >;
    const bounds = (values: (number | null)[], pick: (...n: number[]) => number) => {
      const numbers = values.filter(v => v !== null) as number[];
      return numbers.length > 0 ? pick(...numbers) : null;
    };
    // The vector records of a Dataset rolled up as its /coverage entry: the union of their properties, the outer bounds
    const rollupOf = (records: VectorRecord[], slug: string) => {
      const own = records.filter(record => record.dataset_id === slug);
      return {
        soil_properties: [...new Set(own.map(record => record.soil_property))].sort(),
        min_depth: bounds(
          own.map(record => record.min_depth),
          Math.min,
        ),
        max_depth: bounds(
          own.map(record => record.max_depth),
          Math.max,
        ),
        min_sampling_date: own.map(record => record.min_sampling_date).reduce(mergeMin, null),
        max_sampling_date: own.map(record => record.max_sampling_date).reduce(mergeMax, null),
      };
    };
    const coverageFacetsOf = (coverageDatasets: FilteredDatasetSummary[], slug: string) => {
      const ds = coverageDatasets.find(d => d.id === slug)!;
      return {
        soil_properties: [...ds.soil_properties!].sort(),
        min_depth: ds.min_depth,
        max_depth: ds.max_depth,
        min_sampling_date: ds.min_sampling_date,
        max_sampling_date: ds.max_sampling_date,
      };
    };

    it('lists one vector record per vector Dataset and Soil Property, then the raster layers coverage counts', async () => {
      // Each: a 0-10 Layer carrying a_<id> and a 10-20 Layer carrying b_<id>
      const twoProperties = (id: number) => ({ depthLayers: 2, soilPropertyNames: [`a_${id}`, `b_${id}`] });
      const { dataset: point, procedure: pointProcedure } = await addVectorData(70, GISDataType.POINT, twoProperties(70));
      const { dataset: polygonal, procedure: polygonalProcedure } = await addVectorData(71, GISDataType.POLYGONAL, twoProperties(71));
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });
      const id = await postFilter();

      const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);
      const coverage = await request(app).get(`/data-filters/${id}/coverage`);

      const rasterCount = coverage.body.datasets.find((ds: FilteredDatasetSummary) => ds.id === layer.dataset.slug).raster_layer_count;
      const procedures = { [point.slug]: pointProcedure, [polygonal.slug]: polygonalProcedure };
      const vectorRecord = (dataset: { slug: string; name: string }, dataType: GISDataType, soilProperty: string, minDepth: number) => ({
        id: `${dataset.slug}:${soilProperty}:${procedures[dataset.slug]}`,
        dataset_id: dataset.slug,
        dataset_name: dataset.name,
        data_type: dataType,
        soil_property: soilProperty,
        min_depth: minDepth,
        max_depth: minDepth + 10,
        min_sampling_date: expect.any(String),
        max_sampling_date: expect.any(String),
        depth_ranges: expect.any(Array),
        years: expect.any(Array),
        procedure: procedures[dataset.slug],
      });
      expect(res.body.slice(0, 4)).toEqual([
        vectorRecord(point, GISDataType.POINT, 'a_70', 0),
        vectorRecord(point, GISDataType.POINT, 'b_70', 10),
        vectorRecord(polygonal, GISDataType.POLYGONAL, 'a_71', 0),
        vectorRecord(polygonal, GISDataType.POLYGONAL, 'b_71', 10),
      ]);
      for (const slug of [point.slug, polygonal.slug]) {
        expect(rollupOf(res.body.slice(0, 4), slug)).toEqual(coverageFacetsOf(coverage.body.datasets, slug));
      }
      const rasterRecords = res.body.slice(4);
      expect(rasterRecords).toHaveLength(rasterCount);
      expect(rasterRecords).toContainEqual(
        expect.objectContaining({
          data_type: GISDataType.RASTER,
          id: layer.id,
          dataset_id: layer.dataset.slug,
          dataset_name: layer.dataset.name,
          soil_property: layer.soil_property.slug,
          procedure: null,
        }),
      );
      // One Soil Property and at most one procedure: plain values, not one-item lists
      expect(res.body.every((record: object) => !('soil_properties' in record) && !('procedures' in record))).toBe(true);
      expect(rasterRecords.every((record: object) => !('file_path' in record) && !('path' in record))).toBe(true);
      expect(rasterRecords[0]).toHaveProperty('min_sampling_date');
      expect(rasterRecords[0]).toHaveProperty('max_sampling_date');
      expect(rasterRecords.every((record: object) => !('reference_period_start' in record) && !('reference_period_stop' in record))).toBe(
        true,
      );
    });

    it('lists no vector record when the data types are raster only', async () => {
      await addVectorDataset(72, GISDataType.POINT);
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });
      const id = await postFilter({ data_types: [GISDataType.RASTER] });

      const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

      expect(res.body.length).toBeGreaterThan(0);
      expect(res.body.every((record: { data_type: string }) => record.data_type === GISDataType.RASTER)).toBe(true);
      expect(res.body[0].dataset_id).toBe(layer.dataset.slug);
    });

    it('lists only the point Datasets when the data types are point only', async () => {
      const point = await addVectorDataset(73, GISDataType.POINT);
      await addVectorDataset(74, GISDataType.POLYGONAL);
      const id = await postFilter({ data_types: [GISDataType.POINT] });

      const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

      expect(res.body).toEqual([expect.objectContaining({ dataset_id: point.slug, data_type: GISDataType.POINT })]);
    });

    it('lists only the Soil Properties of the Layers the max_depth criterion keeps, each with its own depth', async () => {
      // Layers 0-10 (prop_a), 10-20 (prop_b), 20-30 (prop_c)
      const { dataset, procedure } = await addVectorData(75, GISDataType.POINT, {
        depthLayers: 3,
        soilPropertyNames: ['prop_a', 'prop_b', 'prop_c'],
      });
      const id = await postFilter({ max_depth: 15, data_types: [GISDataType.POINT] });

      const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

      expect(res.body).toEqual([
        expect.objectContaining({ id: `${dataset.slug}:prop_a:${procedure}`, soil_property: 'prop_a', min_depth: 0, max_depth: 10 }),
        expect.objectContaining({ id: `${dataset.slug}:prop_b:${procedure}`, soil_property: 'prop_b', min_depth: 10, max_depth: 20 }),
      ]);
    });

    it('gives each record the procedure of its matching Observations, not those of the measured properties', async () => {
      // Layers 0-10 (prop_a), 10-20 (prop_b)
      const { dataset, procedure } = await addVectorData(77, GISDataType.POINT, {
        depthLayers: 2,
        soilPropertyNames: ['prop_a', 'prop_b'],
      });
      dataset.measured_properties = [{ soil_property_id: 'prop_a', procedure_id: 'proc-without-observations' }];
      await dataset.save();

      const res = await request(app)
        .get(`/data-filters/${await postFilter({ data_types: [GISDataType.POINT] })}/layers`)
        .expect(StatusCodes.OK);

      expect(res.body).toEqual([
        expect.objectContaining({ soil_property: 'prop_a', procedure }),
        expect.objectContaining({ soil_property: 'prop_b', procedure }),
      ]);
    });

    it('lists one record per procedure of a Soil Property, and one with no procedure for the Observations that have none', async () => {
      const { dataset, procedure: first } = await addVectorData(78, GISDataType.POINT, { depthLayers: 1, soilPropertyNames: ['prop_a'] });
      const [{ id: datasetLayerId }] = await (
        await getDataSource()
      ).query(`SELECT id FROM ${process.env.POSTGRES_SCHEMA}.dataset_layers WHERE dataset_id = $1 LIMIT 1`, [dataset.id]);
      const second = await addProcedure('zz_second_procedure');
      await addObservations([1001], second.id, datasetLayerId);
      await addObservations([1002], null as unknown as string, datasetLayerId);

      const res = await request(app)
        .get(`/data-filters/${await postFilter({ data_types: [GISDataType.POINT] })}/layers`)
        .expect(StatusCodes.OK);

      // By procedure, the one with none first
      expect(res.body.map(({ id, soil_property, procedure }: VectorFilterLayer) => ({ id, soil_property, procedure }))).toEqual([
        { id: `${dataset.slug}:prop_a`, soil_property: 'prop_a', procedure: null },
        ...[first, second.slug]
          .sort((a, b) => a.localeCompare(b))
          .map(procedure => ({ id: `${dataset.slug}:prop_a:${procedure}`, soil_property: 'prop_a', procedure })),
      ]);
    });

    it('gives an undated Layer the Dataset reference period, as coverage does', async () => {
      const dataset = await addVectorDataset(76, GISDataType.POINT, { addNullValues: true });
      dataset.reference_period_start = '2010-01-01';
      await dataset.save();
      const id = await postFilter({ data_types: [GISDataType.POINT] });

      const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);
      const coverage = await request(app).get(`/data-filters/${id}/coverage`);

      expect(rollupOf(res.body, dataset.slug)).toEqual(coverageFacetsOf(coverage.body.datasets, dataset.slug));
      expect(res.body[0].min_sampling_date).toMatch(/^2010-01-01/);
    });

    describe('depth_ranges of a vector record', () => {
      // Sets the recorded depths of the Dataset's Layers, in the order addSyntheticData made them
      const setLayerDepths = async (datasetId: string, depths: [number, number][]) => {
        const dataSource = await getDataSource();
        const schema = process.env.POSTGRES_SCHEMA;
        const layers: { id: string }[] = await dataSource.query(
          `SELECT DISTINCT l.id, l.min_depth FROM ${schema}.layers l
           JOIN ${schema}.dataset_layers dl ON dl.layer_id = l.id
           WHERE dl.dataset_id = $1 AND l.min_depth IS NOT NULL ORDER BY l.min_depth`,
          [datasetId],
        );
        for (const [index, [min, max]] of depths.entries()) {
          await dataSource.query(`UPDATE ${schema}.layers SET min_depth = $1, max_depth = $2 WHERE id = $3`, [min, max, layers[index]!.id]);
        }
      };

      it('lists the Standard Depth Range each of its Layers takes, as /coverage does for the Dataset', async () => {
        const dataset = await addVectorDataset(77, GISDataType.POINT, { depthLayers: 3 });
        // 0–300 holds more than half of no range, so it takes none and adds none
        await setLayerDepths(dataset.id, [
          [0, 30],
          [100, 150],
          [0, 300],
        ]);
        const id = await postFilter({ data_types: [GISDataType.POINT] });

        const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);
        const coverage = await request(app).get(`/data-filters/${id}/coverage`).expect(StatusCodes.OK);

        const ranges = [
          { min_depth: 0, max_depth: 30 },
          { min_depth: 100, max_depth: 200 },
        ];
        expect(res.body[0].depth_ranges).toEqual(ranges);
        // Coverage lists null too, for the Layer that takes no range
        expect(coverage.body.datasets[0].depth_ranges).toEqual([null, ...ranges]);
        expect(coverage.body.depth_range_set).toEqual({ id: 1, edges: [0, 30, 100, 200], active: true });
      });

      it('drops the ranges of the Layers a max_depth criterion excludes', async () => {
        const dataset = await addVectorDataset(78, GISDataType.POINT, { depthLayers: 2 });
        await setLayerDepths(dataset.id, [
          [0, 30],
          [100, 150],
        ]);
        const id = await postFilter({ max_depth: 10, data_types: [GISDataType.POINT] });

        const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

        expect(res.body[0].depth_ranges).toEqual([{ min_depth: 0, max_depth: 30 }]);
      });

      it('takes the Dataset depth for a Layer without one', async () => {
        // A 0-10 Layer, and a Layer with no depth
        const dataset = await addVectorDataset(79, GISDataType.POINT, { addNullValues: true });
        dataset.soil_depth = { min: 100, max: 150 };
        await dataset.save();
        const id = await postFilter({ data_types: [GISDataType.POINT] });

        const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

        expect(res.body[0].depth_ranges).toEqual([
          { min_depth: 0, max_depth: 30 },
          { min_depth: 100, max_depth: 200 },
        ]);
      });
    });

    describe('years of a vector record', () => {
      // Dates the 0-10 Layer 2015-06 and the 10-20 Layer 2018
      const setLayerDates = async (datasetId: string) => {
        const dataSource = await getDataSource();
        const schema = process.env.POSTGRES_SCHEMA;
        await dataSource.query(
          `UPDATE ${schema}.layers SET sampling_date = CASE WHEN min_depth = 0 THEN '2015-06' ELSE '2018' END
           WHERE min_depth IS NOT NULL AND id IN (SELECT layer_id FROM ${schema}.dataset_layers WHERE dataset_id = $1)`,
          [datasetId],
        );
      };

      it('lists the years its Layers were sampled in, none for an undated one, and not on /coverage', async () => {
        // Plus a Layer with no date or depth
        const dataset = await addVectorDataset(80, GISDataType.POINT, { depthLayers: 2, addNullValues: true });
        dataset.reference_period_start = '2010';
        dataset.reference_period_stop = '2012';
        await dataset.save();
        await setLayerDates(dataset.id);
        const id = await postFilter({ data_types: [GISDataType.POINT] });

        const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);
        const coverage = await request(app).get(`/data-filters/${id}/coverage`).expect(StatusCodes.OK);

        expect(res.body[0].years).toEqual([2015, 2018]);
        expect(coverage.body.datasets.every((ds: object) => !('years' in ds))).toBe(true);
      });

      it('drops the years of the Layers a min_sampling_date criterion excludes', async () => {
        const dataset = await addVectorDataset(81, GISDataType.POINT, { depthLayers: 2 });
        await setLayerDates(dataset.id);
        const id = await postFilter({ min_sampling_date: '2016', data_types: [GISDataType.POINT] });

        const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

        expect(res.body[0].years).toEqual([2018]);
      });
    });

    it('lists nothing when no data is in the AOI', async () => {
      const id = await postFilter({}, [filteringPolygon]);

      const res = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);

      expect(res.body).toEqual([]);
    });

    it('returns 404 for an unknown filter', async () => {
      await request(app).get('/data-filters/00000000-0000-4000-8000-000000000000/layers').expect(StatusCodes.NOT_FOUND);
    });

    it('lists the layers of a LOADED raster Dataset to an admin only', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.LOADED });
      const id = await postFilter();
      const admin = { Authorization: `Bearer ${await getDataAdminToken()}` };

      const anonymous = await request(app).get(`/data-filters/${id}/layers`).expect(StatusCodes.OK);
      const asAdmin = await request(app).get(`/data-filters/${id}/layers`).set(admin).expect(StatusCodes.OK);

      expect(anonymous.body).toEqual([]);
      expect(asAdmin.body.map((record: { id: string }) => record.id)).toContain(layer.id);
    });
  });

  describe('GET /data-filters/{filterId}/geometries', () => {
    const secondPolygon = {
      type: 'Polygon',
      coordinates: [
        [
          [3, 3],
          [4, 3],
          [4, 4],
          [3, 4],
          [3, 3],
        ],
      ],
    };

    it('returns the filter geometries as a GeoJSON FeatureCollection', async () => {
      const resPost = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [filteringPolygon, secondPolygon] })
        .expect(StatusCodes.CREATED);

      const res = await request(app).get(`/data-filters/${resPost.body.id}/geometries`).expect(StatusCodes.OK);

      expect(res.body.type).toBe('FeatureCollection');
      expect(res.body.total).toBe(2);
      expect(res.body.features).toHaveLength(2);
      // A page that returned everything must not advertise a further page.
      expect(res.body.next_cursor).toBeNull();
      for (const feature of res.body.features) {
        expect(feature.type).toBe('Feature');
        expect(feature.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(feature.geometry.type).toBe('Polygon');
        expect(feature.properties.area_m2).toBeGreaterThan(0);
      }
    });

    it('walks every geometry exactly once across cursor pages', async () => {
      const resPost = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [filteringPolygon, secondPolygon] })
        .expect(StatusCodes.CREATED);

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query = `limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const res = await request(app).get(`/data-filters/${resPost.body.id}/geometries?${query}`).expect(StatusCodes.OK);
        expect(res.body.total).toBe(2); // total is page-independent
        expect(res.body.features).toHaveLength(1);
        seen.push(res.body.features[0].id);
        cursor = res.body.next_cursor;
        pages++;
        expect(pages).toBeLessThanOrEqual(3); // guards against a cursor that never advances
      } while (cursor !== null);

      expect(pages).toBe(2);
      expect(new Set(seen).size).toBe(2); // no duplicates, no omissions
    });

    it('rejects a malformed cursor with 400 rather than failing on the uuid cast', async () => {
      const resPost = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [filteringPolygon] })
        .expect(StatusCodes.CREATED);

      await request(app).get(`/data-filters/${resPost.body.id}/geometries?cursor=not-base64`).expect(StatusCodes.BAD_REQUEST);

      const wrongShape = Buffer.from(JSON.stringify({ id: 'nonsense' })).toString('base64');
      await request(app)
        .get(`/data-filters/${resPost.body.id}/geometries?cursor=${encodeURIComponent(wrongShape)}`)
        .expect(StatusCodes.BAD_REQUEST);
    });

    it('returns an empty page for a well-formed cursor that points past the last geometry', async () => {
      // Validation must reject only malformed cursors, not unknown ones: a valid id that
      // is simply not on this filter is a legitimate (empty) page, never a 400.
      const resPost = await request(app)
        .post('/data-filters')
        .send({ parameters: {}, geometries: [filteringPolygon] })
        .expect(StatusCodes.CREATED);

      const beyondLast = Buffer.from(JSON.stringify({ id: 'ffffffff-ffff-4fff-bfff-ffffffffffff' })).toString('base64');
      const res = await request(app)
        .get(`/data-filters/${resPost.body.id}/geometries?cursor=${encodeURIComponent(beyondLast)}`)
        .expect(StatusCodes.OK);

      expect(res.body.features).toEqual([]);
      expect(res.body.next_cursor).toBeNull();
      expect(res.body.total).toBe(1); // total stays the filter's real count
    });

    it('returns 404 for an unknown filter', async () => {
      await request(app).get('/data-filters/960ee487-a6bd-4da8-8ef0-da6ef23d0e80/geometries').expect(StatusCodes.NOT_FOUND);
    });

    it('returns an empty collection for a filter without geometries', async () => {
      const resPost = await request(app).post('/data-filters').send({ parameters: {}, geometries: [] }).expect(StatusCodes.CREATED);

      const res = await request(app).get(`/data-filters/${resPost.body.id}/geometries`).expect(StatusCodes.OK);
      expect(res.body.total).toBe(0);
      expect(res.body.features).toEqual([]);
      expect(res.body.next_cursor).toBeNull();
    });
  });

  describe('GET /data-filters/{filterId}/layers/{layerId}/tiles/{z}/{x}/{y}', () => {
    // Around the synthetic Dataset's Features
    const aoi = {
      type: 'Polygon',
      coordinates: [
        [
          [-82, -35],
          [-82, -33],
          [-80, -33],
          [-80, -35],
          [-82, -35],
        ],
      ],
    };
    const postFilter = async (parameters: object = {}) =>
      (
        await request(app)
          .post('/data-filters')
          .send({ parameters, geometries: [aoi] })
      ).body.id as string;
    // A public point Dataset in the AOI, and the id of its one vector Filter Layer
    const addPointLayer = async (id: number) => {
      const { dataset, procedure } = await addSyntheticData({ ...syntheticDataOptions, id, spatial_extent: [-81.5, -34.5, -81, -34] });
      return `${dataset.slug}:${syntheticDataOptions.soilPropertyNames[0]}:${procedure!.slug}`;
    };
    const tilePath = (filterId: string, layerId: string, z: number, x: number, y: number) =>
      `/data-filters/${filterId}/layers/${encodeURIComponent(layerId)}/tiles/${z}/${x}/${y}`;

    it('is 404 for an unknown filter', async () => {
      const layerId = await addPointLayer(140);

      await request(app)
        .get(tilePath('00000000-0000-4000-8000-000000000000', layerId, 0, 0, 0))
        .expect(StatusCodes.NOT_FOUND);
    });

    it('is 404 for a layer the filter does not list', async () => {
      await addPointLayer(141);
      const filterId = await postFilter();

      await request(app)
        .get(tilePath(filterId, 'test_dataset_141:ph:unknown_procedure', 0, 0, 0))
        .expect(StatusCodes.NOT_FOUND);
    });

    it('is 400 for a tile that does not exist at its zoom, or a zoom above the maximum', async () => {
      const layerId = await addPointLayer(142);
      const filterId = await postFilter();

      await request(app)
        .get(tilePath(filterId, layerId, 2, 4, 0))
        .expect(StatusCodes.BAD_REQUEST);
      await request(app)
        .get(tilePath(filterId, layerId, 2, 0, 4))
        .expect(StatusCodes.BAD_REQUEST);
      await request(app)
        .get(tilePath(filterId, layerId, 23, 0, 0))
        .expect(StatusCodes.BAD_REQUEST);
    });

    it('is 204 for a tile with nothing of the layer, cached privately for a short time', async () => {
      const layerId = await addPointLayer(143);
      const filterId = await postFilter();

      // Far north of the AOI
      const res = await request(app)
        .get(tilePath(filterId, layerId, 2, 0, 0))
        .expect(StatusCodes.NO_CONTENT);

      expect(res.headers['cache-control']).toBe('private, max-age=300');
      // Else the browser would answer another user from its cache
      expect(res.headers['vary']).toContain('Authorization');
    });

    describe('which layer it draws, and for whom', () => {
      const FAR_NORTH: [number, number, number] = [2, 0, 0];
      const getTile = (filterId: string, layerId: string, headers: Record<string, string> = {}) =>
        request(app)
          .get(tilePath(filterId, layerId, ...FAR_NORTH))
          .set(headers);
      const setDataset = async (slug: string, assignments: string) =>
        (await getDataSource()).query(`UPDATE ${process.env.POSTGRES_SCHEMA}.datasets SET ${assignments} WHERE slug = $1`, [slug]);
      const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

      it('draws a public layer for a caller without a token', async () => {
        const layerId = await addPointLayer(150);

        await getTile(await postFilter(), layerId).expect(StatusCodes.NO_CONTENT);
      });

      it('is 403 for a private Dataset without preview, and draws it with preview', async () => {
        const layerId = await addPointLayer(151);
        await setDataset('test_dataset_151', `visibility = 'private'`);
        const filterId = await postFilter();
        const reader = bearer(getUserToken('tile-reader', 'tile-reader@example.com'));

        await getTile(filterId, layerId).expect(StatusCodes.FORBIDDEN);
        await getTile(filterId, layerId, reader).expect(StatusCodes.FORBIDDEN);
        await request(app)
          .put('/datasets/test_dataset_151/entitlements')
          .set(bearer(await getSuperAdminToken()))
          .send({ 'tile-reader@example.com': ['preview'] })
          .expect(StatusCodes.OK);
        await getTile(filterId, layerId, reader).expect(StatusCodes.NO_CONTENT);
      });

      it('is 404 for a LOADED Dataset, but draws it for an admin', async () => {
        const layerId = await addPointLayer(152);
        await setDataset('test_dataset_152', `status = '${IngestionStatus.LOADED}'`);
        const filterId = await postFilter();

        await getTile(filterId, layerId).expect(StatusCodes.NOT_FOUND);
        await getTile(filterId, layerId, bearer(await getDataAdminToken())).expect(StatusCodes.NO_CONTENT);
      });

      it.each(['test_dataset_153:ph:test_procedure_153:extra', 'test_dataset_153::test_procedure_153', ':ph', 'test_dataset_153'])(
        'is 404 for the malformed layer id %s',
        async layerId => {
          await addPointLayer(153);

          await getTile(await postFilter(), layerId).expect(StatusCodes.NOT_FOUND);
        },
      );

      it('draws a layer named by old slugs of its renamed Dataset, Soil Property and procedure', async () => {
        const currentLayerId = await addPointLayer(154);
        const dataSource = await getDataSource();
        const schema = process.env.POSTGRES_SCHEMA;
        await dataSource.query(`UPDATE ${schema}.datasets SET name = name || ' renamed' WHERE slug = 'test_dataset_154'`);
        await dataSource.query(`UPDATE ${schema}.soil_properties SET property_name = property_name || ' renamed' WHERE slug = 'ph'`);
        // A procedure's slug follows its vocabulary, so its rename is recorded directly
        const procedureSlug = currentLayerId.split(':')[2];
        await dataSource.query(
          `INSERT INTO ${schema}.slug_history (entity_id, entity_type, slug)
           SELECT id, 'procedures', 'old_procedure_154' FROM ${schema}.procedures WHERE slug = $1`,
          [procedureSlug],
        );
        const filterId = await postFilter();
        const [current] = (await request(app).get(`/data-filters/${filterId}/layers`)).body;
        expect(current.id).toBe(`test_dataset_154-renamed:ph-renamed:${procedureSlug}`);

        await getTile(filterId, 'test_dataset_154:ph:old_procedure_154').expect(StatusCodes.NO_CONTENT);
        await getTile(filterId, current.id).expect(StatusCodes.NO_CONTENT);
      });

      it('draws a Raster Layer the filter lists, and is 404 for one it does not', async () => {
        const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });
        const filterId = await postFilter();
        const elsewhere = (
          await request(app)
            .post('/data-filters')
            .send({ parameters: {}, geometries: [filteringPolygon] })
        ).body.id;

        await getTile(filterId, layer.id).expect(StatusCodes.NO_CONTENT);
        await getTile(elsewhere, layer.id).expect(StatusCodes.NOT_FOUND);
        await getTile(filterId, '00000000-0000-4000-8000-000000000000').expect(StatusCodes.NOT_FOUND);
      });
    });

    describe('what it draws', () => {
      /** The tile holding a point at a zoom. */
      const tileOf = ([lon, lat]: number[], z: number): [number, number, number] => {
        const tiles = 2 ** z;
        const latitude = (lat! * Math.PI) / 180;
        return [z, Math.floor(((lon! + 180) / 360) * tiles), Math.floor(((1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2) * tiles)];
      };
      // supertest has already unzipped the body
      const decodeLayer = (mvt: Buffer) => decodeMvt(mvt, 'values');
      // supertest leaves an MVT body unparsed
      const getMvt = (path: string) =>
        request(app)
          .get(path)
          .set('Accept-Encoding', 'gzip')
          .buffer(true)
          .parse((res, callback) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => callback(null, Buffer.concat(chunks)));
          });

      it('draws a vector layer as gzipped MVT: Features from the detail zoom up, cells below it', async () => {
        const { dataset, procedure, features } = await addSyntheticData({
          ...syntheticDataOptions,
          id: 160,
          featureCount: 2,
          spatial_extent: [-81.5, -34.5, -81, -34],
        });
        const filterId = await postFilter();
        const layerId = `${dataset.slug}:${syntheticDataOptions.soilPropertyNames[0]}:${procedure!.slug}`;
        const [first] = await (
          await getDataSource()
        ).query(`SELECT id, ST_X(geom) AS lon, ST_Y(geom) AS lat FROM ${process.env.POSTGRES_SCHEMA}.features WHERE id = $1`, [
          features[0]!.id,
        ]);

        const detail = await getMvt(tilePath(filterId, layerId, ...tileOf([first.lon, first.lat], 18))).expect(StatusCodes.OK);
        const world = await getMvt(tilePath(filterId, layerId, 0, 0, 0)).expect(StatusCodes.OK);

        expect(detail.headers['content-type']).toContain('application/vnd.mapbox-vector-tile');
        expect(detail.headers['content-encoding']).toBe('gzip');
        expect(detail.headers['cache-control']).toBe('private, max-age=300');
        expect(detail.headers['vary']).toContain('Authorization');
        expect(detail.headers['vary']).toContain('Accept-Encoding');
        const [feature] = decodeLayer(detail.body);
        expect(feature!.properties).toMatchObject({ feature_id: first.id, count: 1, value: expect.any(Number) });
        const cells = decodeLayer(world.body);
        expect(cells).toHaveLength(1);
        expect(cells[0]!.properties).toMatchObject({ count: 2, value: expect.any(Number) });
      });

      it('draws a Raster Layer as gzipped MVT squares with a value, and nothing outside the AOI', async () => {
        const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });
        const filterId = await postFilter();
        // In the default fixture's one patch of data
        const onData = tileOf([-80.79, -33.77], 12);

        const res = await getMvt(tilePath(filterId, layer.id, ...onData)).expect(StatusCodes.OK);

        const squares = decodeLayer(res.body);
        expect(squares.length).toBeGreaterThan(0);
        expect(squares.every(square => square.type === 'Polygon' && typeof square.properties['value'] === 'number')).toBe(true);
        await request(app)
          .get(tilePath(filterId, layer.id, ...tileOf([-79.5, -33.77], 12)))
          .expect(StatusCodes.NO_CONTENT);
      });
    });
  });
});
