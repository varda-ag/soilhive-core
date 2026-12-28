import { describe, it, expect, beforeEach, jest, afterAll } from '@jest/globals';
import * as fs from 'fs';
import * as turf from '@turf/turf';
import { MultiPolygon, Polygon } from 'geojson';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import {
  addAssetToRasterLayer,
  addDatasetLayer,
  addFile,
  addLayer,
  addObservations,
  addProcedure,
  addRasterData,
  addSyntheticData,
  syntheticDataOptions,
} from '../../src/utils/mock';
import SoilDataStorage, {
  buildDatasetFilterClauses,
  getEnabledRasterFilterTables,
  hasRasterFilters,
  resetEnabledRasterFilterTablesCache,
} from '../../src/data-layer/SoilDataStorage';
import DatasetEntity from '../../src/entities/Dataset';
import { Token } from '../../src/interfaces/Token';
import { decodeCursor } from '../../src/utils/cursor';
import { addRasterFilterData, addRasterFilterMappings, makeFilter } from '../helper';
import { GISDataType, IngestionStatus } from '../../src/types/data';
import * as RasterUtilsModule from '../../src/utils/raster';
import * as FilteringMasksModule from '../../src/data-layer/FilteringMasks';
import { invalidGeometryPayload } from './invalidGeometryPayload.ts';
import { getVectorMaskCtes, renderCtes } from '../../src/data-layer/FilteringMasks';
import { FilterCriteria } from '../../src/interfaces/DatasetFilter';
import path from 'path';
import * as computeRasterFootprints from '../../src/scripts/computeRasterFootprints';
import { writableAsset } from '../assets';

// addRasterData ingests through the real pipeline — at the production MIN_TILES=256 floor that's 60s+ per call even for
// these tiny fixtures.
(computeRasterFootprints as unknown as { MIN_TILES: number }).MIN_TILES = 16;

const bbox = [0, 0, 1, 1];
const bboxPolygon: Polygon = getPolygonFromBbox(bbox);

const entitlements = {};
const filteringMaskCoordinates = [
  [-80.721933926, -33.788328755],
  [-80.721933926, -33.783977188],
  [-80.717474913, -33.783977188],
  [-80.717474913, -33.788328755],
  [-80.721933926, -33.788328755],
];

describe('hasRasterFilters', () => {
  it('returns true when parameters.raster_filters is non-empty', () => {
    expect(hasRasterFilters({ raster_filters: { land_cover: [1, 2] } })).toBe(true);
  });

  it('returns false when parameters.raster_filters is empty or absent', () => {
    expect(hasRasterFilters({ raster_filters: {} })).toBe(false);
    expect(hasRasterFilters({})).toBe(false);
  });
});

describe('SoilDataStorage class', () => {
  it.each([GISDataType.POINT, GISDataType.POLYGONAL])('Filtering should return some results', async (featureGeometryType: string) => {
    const layers = 5;
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      depthLayers: layers,
      soilPropertyNames: ['prop1', 'prop2'],
      featureGeometryType,
    });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const results = await sds.filterVector(entityManager, await makeFilter(entityManager, getPolygonFromBbox([0, 0, 10, 10])));
    expect(results.length).toBe(1);
    expect(results[0].dataset_layer_count).toBe(layers);
    expect(results[0].soil_properties).toContain('prop1');
    expect(results[0].soil_properties).toContain('prop2');
    expect(results[0].licenses).toContain('test_license_1');
    expect(results[0].visibility).toBe('public');
    const resultDatasetIds = results.map(r => r.id);
    expect(resultDatasetIds).toContain(dataset.slug);
  });

  it.each([
    ['point', 2],
    ['polygonal', 0],
    ['raster', 0],
    [undefined, 0],
    ['', 0],
    ['wrong', 0],
  ])('Filtering by GIS data type should return expected datasets', async (filterType, expectedDatasetCount) => {
    const datasets: DatasetEntity[] = [];
    for (let i = 0; i < expectedDatasetCount; i++) {
      // Always a point dataset
      datasets.push((await addSyntheticData({ ...syntheticDataOptions, id: i, soilPropertyNames: [`${i}`] })).dataset);
    }
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const results = await sds.filterVector(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { data_types: [filterType as GISDataType] }),
    );
    expect(results.length).toBe(expectedDatasetCount);
    for (let i = 0; i < expectedDatasetCount; i++) {
      expect(datasets.map(d => d.slug)).toContain(results[i].id);
    }
  });

  it('Filtering by visibility should match datasets by their visibility attribute', async () => {
    const { dataset: publicDataset } = await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['prop_pub'] });
    const { dataset: privateDataset } = await addSyntheticData({ ...syntheticDataOptions, id: 2, soilPropertyNames: ['prop_priv'] });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE datasets SET visibility = 'private' WHERE id = $1`, [privateDataset.id]);

    const publicOnly = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon, { visibility: 'public' }));
    expect(publicOnly.map(r => r.id)).toEqual([publicDataset.slug]);

    const privateOnly = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon, { visibility: 'private' }));
    expect(privateOnly.map(r => r.id)).toEqual([privateDataset.slug]);

    // Absent means unconstrained (ADR 0011: attribute filter, not entitlement-aware)
    const unconstrained = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon, {}));
    expect(unconstrained.map(r => r.id).sort()).toEqual([privateDataset.slug, publicDataset.slug].sort());
  });

  describe('filterVectorLayers', () => {
    // Layer 0-10 carries prop_a, Layer 10-20 carries prop_b, both sampled on 2021-01-01; the Dataset spans 0-20 and 2021
    const addTwoPropertyDataset = () =>
      addSyntheticData({ ...syntheticDataOptions, id: 1, depthLayers: 2, soilPropertyNames: ['prop_a', 'prop_b'] });
    const byFilterLayer = <T extends { soil_property: string; procedure: string | null }>(rows: T[]): T[] =>
      [...rows].sort((a, b) => a.soil_property.localeCompare(b.soil_property) || (a.procedure ?? '').localeCompare(b.procedure ?? ''));

    it('gives one row per Soil Property of a vector Dataset, with its own bounds, depth ranges, years and procedure', async () => {
      const { dataset, procedure } = await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      const sds = new SoilDataStorage();

      const rows = await sds.filterVectorLayers(entityManager, await makeFilter(entityManager, bboxPolygon));

      const common = { dataset_id: dataset.slug, dataset_name: dataset.name, data_type: GISDataType.POINT, procedure: procedure!.slug };
      expect(byFilterLayer(rows)).toEqual([
        {
          ...common,
          soil_property: 'prop_a',
          min_depth: 0,
          max_depth: 10,
          min_sampling_date: '2021-01-01',
          max_sampling_date: '2021-01-01',
          depth_ranges: [
            { min_depth: 0, max_depth: 5 },
            { min_depth: 5, max_depth: 15 },
          ],
          years: [2021],
        },
        {
          ...common,
          soil_property: 'prop_b',
          min_depth: 10,
          max_depth: 20,
          min_sampling_date: '2021-01-01',
          max_sampling_date: '2021-01-01',
          depth_ranges: [
            { min_depth: 5, max_depth: 15 },
            { min_depth: 15, max_depth: 30 },
          ],
          years: [2021],
        },
      ]);
    });

    it('gives one row per procedure of the matching Observations, and one with no procedure for those that have none', async () => {
      const { dataset, features, soilProperties, procedure: firstProcedure } = await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      // A 30-40 Layer from 2023: prop_a measured with a second procedure, prop_b with none
      const layer = await addLayer(undefined, '2023-05-01', 30, 40, 'A9');
      const second = await addProcedure('second_procedure');
      await addObservations([1], second.id, (await addDatasetLayer(dataset.id, layer.id, features[0]!.id, soilProperties[0]!.id)).id);
      await addObservations(
        [2],
        null as unknown as string,
        (await addDatasetLayer(dataset.id, layer.id, features[0]!.id, soilProperties[1]!.id)).id,
      );
      // Measured properties do not make a row: only Observations do
      await entityManager
        .getRepository(DatasetEntity)
        .update(dataset.id, { measured_properties: [{ soil_property_id: 'prop_a', procedure_id: 'proc-without-observations' }] });
      const first = firstProcedure!.slug;
      const sds = new SoilDataStorage();

      const rows = byFilterLayer(await sds.filterVectorLayers(entityManager, await makeFilter(entityManager, bboxPolygon)));

      expect(
        rows.map(({ soil_property, procedure, min_depth, max_depth, years }) => ({
          soil_property,
          procedure,
          min_depth,
          max_depth,
          years,
        })),
      ).toEqual(
        byFilterLayer([
          { soil_property: 'prop_a', procedure: first, min_depth: 0, max_depth: 10, years: [2021] },
          { soil_property: 'prop_a', procedure: second.slug, min_depth: 30, max_depth: 40, years: [2023] },
          { soil_property: 'prop_b', procedure: null, min_depth: 30, max_depth: 40, years: [2023] },
          { soil_property: 'prop_b', procedure: first, min_depth: 10, max_depth: 20, years: [2021] },
        ]),
      );
    });

    it('gives one row for several Observations of one procedure, and none for a DatasetLayer with no Observation', async () => {
      const { dataset, features, soilProperties, procedure: firstProcedure } = await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      // A 50-60 Layer from 2024: prop_a measured three times with one procedure, prop_b not measured
      const layer = await addLayer(undefined, '2024-05-01', 50, 60, 'A10');
      const second = await addProcedure('second_procedure');
      await addObservations([1, 2, 3], second.id, (await addDatasetLayer(dataset.id, layer.id, features[0]!.id, soilProperties[0]!.id)).id);
      await addDatasetLayer(dataset.id, layer.id, features[0]!.id, soilProperties[1]!.id);
      const first = firstProcedure!.slug;
      const sds = new SoilDataStorage();

      const rows = byFilterLayer(await sds.filterVectorLayers(entityManager, await makeFilter(entityManager, bboxPolygon)));

      expect(
        rows.map(({ soil_property, procedure, min_depth, max_depth, years }) => ({
          soil_property,
          procedure,
          min_depth,
          max_depth,
          years,
        })),
      ).toEqual(
        byFilterLayer([
          { soil_property: 'prop_a', procedure: first, min_depth: 0, max_depth: 10, years: [2021] },
          { soil_property: 'prop_a', procedure: second.slug, min_depth: 50, max_depth: 60, years: [2024] },
          { soil_property: 'prop_b', procedure: first, min_depth: 10, max_depth: 20, years: [2021] },
        ]),
      );
    });

    it.each([
      [{ max_depth: 5 }, ['prop_a']],
      [{ soil_properties: ['prop_b'] }, ['prop_b']],
      [{ licenses: ['test_license_1'] }, ['prop_a', 'prop_b']],
      [{ licenses: ['no_such_license'] }, []],
      [{ data_types: [GISDataType.RASTER] }, []],
    ])('keeps only the Soil Properties of the Layers that match %j', async (criteria, expected) => {
      await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      const sds = new SoilDataStorage();

      const rows = await sds.filterVectorLayers(entityManager, await makeFilter(entityManager, bboxPolygon, criteria as FilterCriteria));

      expect(byFilterLayer(rows).map(row => row.soil_property)).toEqual(expected);
    });

    it('lists a LOADED Dataset only when its status is given', async () => {
      const { dataset } = await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      await entityManager.getRepository(DatasetEntity).update(dataset.id, { status: IngestionStatus.LOADED });
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon);

      expect(await sds.filterVectorLayers(entityManager, filter)).toEqual([]);
      const rows = await sds.filterVectorLayers(entityManager, filter, undefined, [IngestionStatus.PUBLISHED, IngestionStatus.LOADED]);
      expect(rows).toHaveLength(2);
    });

    it('gives an undated Layer the period of its Dataset, but no years', async () => {
      const { dataset, soilProperties } = await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      await entityManager.query(
        `UPDATE layers SET sampling_date = NULL
         WHERE id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1 AND soil_property_id = $2)`,
        [dataset.id, soilProperties[1]!.id],
      );
      const sds = new SoilDataStorage();

      const [, propB] = byFilterLayer(await sds.filterVectorLayers(entityManager, await makeFilter(entityManager, bboxPolygon)));

      expect(propB).toMatchObject({
        soil_property: 'prop_b',
        min_sampling_date: '2021-01-01',
        max_sampling_date: '2021-12-31',
        years: [],
      });
    });

    it('counts a Layer carrying two Soil Properties for both', async () => {
      const { dataset, features, soilProperties } = await addTwoPropertyDataset();
      const entityManager = await getEntityManager();
      // The 0-10 Layer also carries prop_b
      const [{ layer_id }] = await entityManager.query(
        `SELECT layer_id FROM dataset_layers WHERE dataset_id = $1 AND soil_property_id = $2 LIMIT 1`,
        [dataset.id, soilProperties[0]!.id],
      );
      const [{ procedure_id }] = await entityManager.query(`SELECT procedure_id FROM observations LIMIT 1`);
      await addObservations([1], procedure_id, (await addDatasetLayer(dataset.id, layer_id, features[0]!.id, soilProperties[1]!.id)).id);
      const sds = new SoilDataStorage();

      const [propA, propB] = byFilterLayer(await sds.filterVectorLayers(entityManager, await makeFilter(entityManager, bboxPolygon)));

      expect(propA).toMatchObject({ soil_property: 'prop_a', min_depth: 0, max_depth: 10 });
      expect(propB).toMatchObject({
        soil_property: 'prop_b',
        min_depth: 0,
        max_depth: 20,
        depth_ranges: [
          { min_depth: 0, max_depth: 5 },
          { min_depth: 5, max_depth: 15 },
          { min_depth: 15, max_depth: 30 },
        ],
      });
    });
  });

  it('filterVectorDatasets should honor the visibility criterion', async () => {
    const { dataset: publicDataset } = await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['prop_pub'] });
    const { dataset: privateDataset } = await addSyntheticData({ ...syntheticDataOptions, id: 2, soilPropertyNames: ['prop_priv'] });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE datasets SET visibility = 'private' WHERE id = $1`, [privateDataset.id]);

    const publicOnly = await sds.filterVectorDatasets(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { visibility: 'public' }),
    );
    expect(publicOnly.map(r => r.id)).toEqual([publicDataset.slug]);

    const privateOnly = await sds.filterVectorDatasets(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { visibility: 'private' }),
    );
    expect(privateOnly.map(r => r.id)).toEqual([privateDataset.slug]);

    const unconstrained = await sds.filterVectorDatasets(entityManager, await makeFilter(entityManager, bboxPolygon, {}));
    expect(unconstrained.map(r => r.id).sort()).toEqual([privateDataset.slug, publicDataset.slug].sort());
  });

  it.each([
    [undefined, undefined, 1, 10],
    [-100, undefined, 1, 10],
    [undefined, 100, 1, 10],
    [100, undefined, 1, 1], // 100 touches max depth
    [undefined, 0, 1, 1], // 0 touches min depth
    [200, undefined, 0, 0], // No depth interval overlap
    [undefined, -200, 0, 0], // No depth interval overlap
    [0, 10, 1, 2], // 0-10 touches layers 0-10 and 10-20
    [0, 50, 1, 6], // 0-50 touches layers 0-10, 10-20, 20-30, 30-40, 40-50, 50-60
    [0, 90, 1, 10],
    [0, 100, 1, 10],
    [-1000, 1000, 1, 10],
    [-2000, -1000, 0, 0],
    [1000, 2000, 0, 0],
  ])('Filtering by depth should return expected data points', async (min_depth, max_depth, expectedResultCount, expectedCount) => {
    await addSyntheticData({ ...syntheticDataOptions, depthLayers: 10 }); // 10 layers with depths 0-100
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filterResults = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon, { min_depth, max_depth }));
    expect(filterResults.length).toBe(expectedResultCount);
    if (expectedResultCount > 0) {
      expect(filterResults[0].dataset_layer_count).toBe(expectedCount);
    }
    const datasetResults = await sds.filterVectorDatasets(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { min_depth, max_depth }),
    );
    expect(datasetResults.length).toBe(expectedResultCount);
    expect(datasetResults.map(ds => ds.id).sort()).toEqual(filterResults.map(ds => ds.id).sort());
  });

  it.each([
    [undefined, undefined, 5],
    ['1999-01-01', undefined, 5],
    [undefined, '2222-01-01', 5],
    ['2020-01-01', undefined, 5], // Default synthetic data sampling date is (2020 + id)-01-01 to (2020 + id)-12-31
    [undefined, '2020-01-01', 1],
    ['2222-01-01', undefined, 0], // No overlap
    [undefined, '1999-01-01', 0], // No depth interval overlap
    ['2020-01-01', '2022-01-01', 3], // touches layers 2021 and 2022
    ['2020-01-01', '2023-01-01', 4], // touches layers 2021, 2022, 2023
    ['2020-01-01', '2024-01-01', 5],
    ['1999-01-01', '2222-01-01', 5],
    ['1000-01-01', '1999-01-01', 0],
    ['2222-01-01', '3333-01-01', 0],
  ])('Filtering by sampling date should return expected data points', async (min_sampling_date, max_sampling_date, expectedResultCount) => {
    for (let i = 0; i < 5; i++) {
      await addSyntheticData({ ...syntheticDataOptions, id: i, soilPropertyNames: [`${i}`] }); // 5 iterations covering 2020-01-01 to 2024-01-01
    }
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filterResults = await sds.filterVector(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { min_sampling_date, max_sampling_date }),
    );
    expect(filterResults.length).toBe(expectedResultCount);
    const datasetResults = await sds.filterVectorDatasets(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { min_sampling_date, max_sampling_date }),
    );
    expect(datasetResults.length).toBe(expectedResultCount);
    expect(datasetResults.map(ds => ds.id).sort()).toEqual(filterResults.map(ds => ds.id).sort());
  });

  // A Partial date stands for the whole year it names, on the Layer and on the Dataset's reference period alike
  it.each([
    ['2015-03-01', undefined, 1],
    ['2016-01-01', undefined, 0],
    [undefined, '2015-01-31', 1],
    [undefined, '2014-12-31', 0],
  ])(
    'Filtering by sampling date treats a year-only date as the whole year (from %s to %s)',
    async (min_sampling_date, max_sampling_date, expected) => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions });
      const entityManager = await getEntityManager();
      await entityManager.query(
        `UPDATE layers SET sampling_date = '2015' WHERE id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1)`,
        [dataset.id],
      );
      await entityManager.query(`UPDATE datasets SET reference_period_start = '2015', reference_period_stop = '2015' WHERE id = $1`, [
        dataset.id,
      ]);
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon, {
        ...(min_sampling_date ? { min_sampling_date } : {}),
        ...(max_sampling_date ? { max_sampling_date } : {}),
      });

      expect(await sds.filterVector(entityManager, filter)).toHaveLength(expected);
      expect(await sds.filterVectorDatasets(entityManager, filter)).toHaveLength(expected);
      expect(await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], 100)).toHaveLength(expected);
    },
  );

  // A Dataset's stored stop is the text MAX of its Layers' dates: `2015-06-01`, though its `2015` Layer runs to December
  it('keeps a Dataset whose stored stop ends before its year-only Layer, and reports that Layer as its latest', async () => {
    const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: 2 });
    const entityManager = await getEntityManager();
    await entityManager.query(
      `UPDATE layers SET sampling_date = CASE WHEN min_depth = 0 THEN '2015' ELSE '2015-06-01' END
       WHERE id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1)`,
      [dataset.id],
    );
    await entityManager.query(`UPDATE datasets SET reference_period_start = '2015', reference_period_stop = '2015-06-01' WHERE id = $1`, [
      dataset.id,
    ]);
    const sds = new SoilDataStorage();

    const [summary] = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon));
    expect(summary?.max_sampling_date).toBe('2015');

    const afterStoredStop = await makeFilter(entityManager, bboxPolygon, { min_sampling_date: '2015-07-01' });
    expect(await sds.filterVector(entityManager, afterStoredStop)).toHaveLength(1);
    expect(await sds.filterVectorDatasets(entityManager, afterStoredStop)).toHaveLength(1);
    const rows = await sds.getSoilData({ entityManager, entitlements }, afterStoredStop, [dataset.slug], 100);
    expect(rows.map(row => row.sampling_date)).toEqual(['2015']);
  });

  // Dataset fallback (ADR 0058): a value the Layer did not record is matched on its Dataset's
  describe('Dataset fallback', () => {
    const updateLayers = async (entityManager: any, datasetId: string, set: string): Promise<void> => {
      await entityManager.query(`UPDATE layers SET ${set} WHERE id IN (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1)`, [
        datasetId,
      ]);
    };

    it.each([
      ['2015-03-01', undefined, 1],
      [undefined, '2015-01-31', 1],
      ['2016-01-01', undefined, 0],
      [undefined, '2014-12-31', 0],
    ])('matches undated Layers on the Dataset reference period (from %s to %s)', async (min_sampling_date, max_sampling_date, expected) => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions });
      const entityManager = await getEntityManager();
      await updateLayers(entityManager, dataset.id, 'sampling_date = NULL');
      await entityManager.query(`UPDATE datasets SET reference_period_start = '2015', reference_period_stop = '2015' WHERE id = $1`, [
        dataset.id,
      ]);
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon, {
        ...(min_sampling_date ? { min_sampling_date } : {}),
        ...(max_sampling_date ? { max_sampling_date } : {}),
      });

      expect(await sds.filterVector(entityManager, filter)).toHaveLength(expected);
      expect(await sds.filterVectorDatasets(entityManager, filter)).toHaveLength(expected);
      expect(await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], 100)).toHaveLength(expected);
      expect(await sds.getSoilDataCount({ entityManager, entitlements }, filter, [dataset.slug])).toBe(expected);
    });

    it('reports the Dataset period for undated Layers, while their rows stay undated', async () => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions });
      const entityManager = await getEntityManager();
      await updateLayers(entityManager, dataset.id, 'sampling_date = NULL');
      await entityManager.query(`UPDATE datasets SET reference_period_start = '2015', reference_period_stop = '2016-06' WHERE id = $1`, [
        dataset.id,
      ]);
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon, { min_sampling_date: '2016-01-01' });

      const [summary] = await sds.filterVector(entityManager, filter);
      expect(summary?.min_sampling_date).toBe('2015');
      expect(summary?.max_sampling_date).toBe('2016-06');
      const rows = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], 100);
      expect(rows.map(row => row.sampling_date)).toEqual([null]);
    });

    // Each depth bound falls back on its own: the Layer keeps its recorded min_depth of 0
    it.each([
      [{ min_depth: 150 }, 1],
      [{ min_depth: 250 }, 0],
      [{ max_depth: 5 }, 1],
    ])('matches a Layer with no recorded max_depth on the Dataset depth (%j)', async (criteria, expected) => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions });
      const entityManager = await getEntityManager();
      await updateLayers(entityManager, dataset.id, 'max_depth = NULL');
      await entityManager.query(`UPDATE datasets SET soil_depth = '{"min": 0, "max": 200}' WHERE id = $1`, [dataset.id]);
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon, criteria);

      const summaries = await sds.filterVector(entityManager, filter);
      expect(summaries).toHaveLength(expected);
      expect(await sds.filterVectorDatasets(entityManager, filter)).toHaveLength(expected);
      const rows = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], 100);
      expect(rows).toHaveLength(expected);
      if (expected > 0) {
        expect(summaries[0]?.max_depth).toBe(200);
        expect(rows[0]?.max_depth).toBeNull();
      }
    });

    it.each([
      [true, 1],
      [false, 0],
    ])('matches unlicensed Layers on the Dataset licences (Dataset licence selected: %s)', async (selected, expected) => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions, datasetLicense: 'dataset only license' });
      const datasetLicense = dataset.licenses![0]!;
      const entityManager = await getEntityManager();
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon, { licenses: [selected ? datasetLicense : 'no_such_license'] });

      const summaries = await sds.filterVector(entityManager, filter);
      expect(summaries).toHaveLength(expected);
      expect(await sds.filterVectorDatasets(entityManager, filter)).toHaveLength(expected);
      expect(await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], 100)).toHaveLength(expected);
      if (expected > 0) {
        expect(summaries[0]?.licenses).toEqual([datasetLicense]);
      }
    });

    it('reports recorded licences together with the Dataset licences an unlicensed Layer falls back to', async () => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions, depthLayers: 2 });
      const recordedLicense = dataset.licenses![0]!;
      const entityManager = await getEntityManager();
      await entityManager.query(
        `UPDATE layers SET license = NULL
         WHERE id = (SELECT layer_id FROM dataset_layers WHERE dataset_id = $1 ORDER BY layer_id LIMIT 1)`,
        [dataset.id],
      );
      await entityManager.query(`UPDATE datasets SET licenses = ARRAY[$2, 'extra_license'] WHERE id = $1`, [dataset.id, recordedLicense]);
      const sds = new SoilDataStorage();

      const [all] = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon));
      expect(all?.licenses.sort()).toEqual(['extra_license', recordedLicense].sort());

      // Only the unlicensed Layer matches, and it carries every licence of its Dataset
      const [extraOnly] = await sds.filterVector(
        entityManager,
        await makeFilter(entityManager, bboxPolygon, { licenses: ['extra_license'] }),
      );
      expect(extraOnly?.dataset_layer_count).toBe(1);
      expect(extraOnly?.licenses.sort()).toEqual(['extra_license', recordedLicense].sort());
    });

    it('matches undated Layers in the live DAI without counting them as dated', async () => {
      const { dataset } = await addSyntheticData({ ...syntheticDataOptions });
      const entityManager = await getEntityManager();
      await updateLayers(entityManager, dataset.id, 'sampling_date = NULL');
      await entityManager.query(`UPDATE datasets SET reference_period_start = '2015', reference_period_stop = '2015' WHERE id = $1`, [
        dataset.id,
      ]);
      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, bboxPolygon, { min_sampling_date: '2015-01-01' });

      const points = await sds.getDaiPointData(entityManager, filter, [0, 0, 1, 1]);
      expect(points).toHaveLength(1);
      expect(points[0]?.num_dated_layers).toBe(0);
      expect(points[0]?.num_distinct_years).toBe(0);
    });
  });

  it.each([
    [undefined, 2, 20],
    [[], 2, 20],
    [[undefined], 0, 0],
    [['X'], 0, 0],
    [['A1'], 2, 3],
    [['A9'], 1, 1],
    [['A1', 'A2'], 2, 6],
    [['A8', 'A9'], 1, 2],
  ])('Filtering by horizon should return expected data points', async (horizons, expectedResultCount, expectedCount) => {
    await addSyntheticData({ ...syntheticDataOptions, depthLayers: 10 }); // 10 layers with horizons A0 -> A9
    await addSyntheticData({
      ...syntheticDataOptions,
      id: 2,
      depthLayers: 5,
      featureCount: 2,
      observationsPerLayer: 2,
      soilPropertyNames: ['x'],
    }); // 5 layers with horizons A0 -> A4, two observations per layer
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filterResults = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon, { horizons } as any));
    expect(filterResults.length).toBe(expectedResultCount);
    if (expectedResultCount > 0) {
      const total: number = filterResults.reduce((acc, curr) => acc + curr.dataset_layer_count!, 0);
      expect(total).toBe(expectedCount);
    }
    const datasetResults = await sds.filterVectorDatasets(entityManager, await makeFilter(entityManager, bboxPolygon, { horizons } as any));
    expect(datasetResults.length).toBe(expectedResultCount);
    expect(datasetResults.map(ds => ds.id).sort()).toEqual(filterResults.map(ds => ds.id).sort());
  });

  it.each([
    [undefined, 2, 20],
    [[], 2, 20],
    [[undefined], 0, 0],
    [['a'], 1, 5],
    [['a', 'b'], 1, 10],
    [['c'], 1, 5],
    [['a', 'c'], 2, 10],
    [['a', 'b', 'c', 'd'], 2, 20],
    [['x'], 0, 0],
  ])('Filtering by soil properties should return expected data points', async (filter, expectedResultCount, expectedCount) => {
    await addSyntheticData({ ...syntheticDataOptions, id: 1, soilPropertyNames: ['a', 'b'], depthLayers: 10 });
    await addSyntheticData({ ...syntheticDataOptions, id: 2, soilPropertyNames: ['c', 'd'], depthLayers: 10 });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filterResults = await sds.filterVector(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { soil_properties: filter as any }),
    );
    expect(filterResults.length).toBe(expectedResultCount);
    if (expectedResultCount > 0) {
      const total: number = filterResults.reduce((acc, curr) => acc + curr.dataset_layer_count!, 0);
      expect(total).toBe(expectedCount);
    }
    const datasetResults = await sds.filterVectorDatasets(
      entityManager,
      await makeFilter(entityManager, bboxPolygon, { soil_properties: filter as any }),
    );
    expect(datasetResults.length).toBe(expectedResultCount);
    expect(datasetResults.map(ds => ds.id).sort()).toEqual(filterResults.map(ds => ds.id).sort());
  });

  it('filterDatasets should only return PUBLISHED datasets, not LOADED or other statuses', async () => {
    const { dataset: publishedDataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 91,
      soilPropertyNames: ['status_test_pub'],
    });
    const { dataset: loadedDataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 92,
      soilPropertyNames: ['status_test_loaded'],
    });

    const entityManager = await getEntityManager();
    await entityManager.getRepository(DatasetEntity).update(loadedDataset.id, { status: IngestionStatus.LOADED });

    const sds = new SoilDataStorage();
    const results = await sds.filterVectorDatasets(entityManager, await makeFilter(entityManager, bboxPolygon));

    expect(results.map(r => r.id)).toContain(publishedDataset.slug);
    expect(results.map(r => r.id)).not.toContain(loadedDataset.slug);
  });

  it('filter (coverage) should only return PUBLISHED datasets, not LOADED or other statuses', async () => {
    const { dataset: publishedDataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 93,
      soilPropertyNames: ['coverage_status_test_pub'],
    });
    const { dataset: loadedDataset } = await addSyntheticData({
      ...syntheticDataOptions,
      id: 94,
      soilPropertyNames: ['coverage_status_test_loaded'],
    });

    const entityManager = await getEntityManager();
    await entityManager.getRepository(DatasetEntity).update(loadedDataset.id, { status: IngestionStatus.LOADED });

    const sds = new SoilDataStorage();
    const results = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon));

    expect(results.map(r => r.id)).toContain(publishedDataset.slug);
    expect(results.map(r => r.id)).not.toContain(loadedDataset.slug);
  });

  it.each([
    [{ min_depth: null }, 1, 1],
    [{ max_depth: null }, 1, 1],
    [{ min_depth: null, max_depth: null }, 1, 1],
    [{ min_sampling_date: null }, 1, 1],
    [{ max_sampling_date: null }, 1, 1],
    [{ min_sampling_date: null, max_sampling_date: null }, 1, 1],
    [{ horizons: [null] }, 1, 1],
    [{ horizons: ['A0', null] }, 1, 2],
  ])('Filtering NULL values should return expected data points', async (filter, expectedResultCount, expectedCount) => {
    // The Dataset has a depth range and period, yet null still matches the Layer that recorded none (ADR 0058)
    await addSyntheticData({ ...syntheticDataOptions, depthLayers: 1, addNullValues: true }); // Adding another layer with NULL values
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const results = await sds.filterVector(entityManager, await makeFilter(entityManager, bboxPolygon, { ...filter }));
    expect(results.length).toBe(expectedResultCount);
    if (expectedResultCount > 0) {
      expect(results[0].dataset_layer_count).toBe(expectedCount);
    }
  });

  it.each([
    {},
    { max_depth: null },
    { min_depth: 0, max_depth: 50 },
    { min_sampling_date: '2020' },
    { max_sampling_date: '2025' },
    { min_sampling_date: null, max_sampling_date: null },
    { horizons: [null] },
    { horizons: ['A0', 'A1'] },
  ])('Datasets list query filter builder should leave spatial filtering to the aoi feature CTEs', filter => {
    const schema = 'test';
    const params: any[] = [];
    const p = (val: any) => {
      params.push(val);
      return `$${params.length}`;
    };
    const { outerWhere, lateralWhere } = buildDatasetFilterClauses(filter, p, schema!);

    // Spatial intersection is enforced by the aoi_features / matching_features CTEs
    // (built on user_geometry_subdivisions pieces), not by the lateral clauses; the
    // dataset-level prefilter works on the pieces' overall extent.
    expect(lateralWhere.some(clause => clause.includes('ST_Intersects'))).toBe(false);
    expect(outerWhere).toContain(`ds.spatial_extent && (SELECT ST_SetSRID(ST_Extent(geom), 4326) FROM aoi)`);
  });

  it('Filtering using cursor and sorting at the same time should return consistent results', async () => {
    const layers = 5;
    const totalObservations = 20;
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      depthLayers: layers,
      soilPropertyNames: ['prop1'],
      featureCount: 2,
      observationsPerLayer: 2,
      useProgressiveObservationValues: true, // Values in the range 1, 2, ..., layers*features*observations = 5*2*2 = 20
    });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filter = await makeFilter(entityManager);
    const limit = 10;
    // Get 10 results sorting by value DESC (20 -> 11)
    const results = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], limit, undefined, '-value');
    expect(results.length).toBe(limit);
    for (let i = 0; i < limit; i++) {
      // Check that values are in the expected order (20, 19, ..., 11)
      expect(results[i].value).toBe(totalObservations - i);
      // Check that decoded cursors contain expected values
      const cursor = decodeCursor(results[i].cursor);
      expect(cursor.id).toBe(results[i].id);
      expect(cursor.column).toBe('-value');
      expect(cursor.value).toBe(totalObservations - i);
    }
    // Take 10th cursor and get the following 10 results, preserving the sort order
    const moreResults = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], limit, results[9].cursor, '-value');
    expect(moreResults.length).toBe(limit);
    // Check result values (10 -> 1)
    for (let i = 0; i < limit; i++) {
      expect(moreResults[i].value).toBe(10 - i);
      const cursor = decodeCursor(moreResults[i].cursor);
      expect(cursor.id).toBe(moreResults[i].id);
      expect(cursor.column).toBe('-value');
      expect(cursor.value).toBe(10 - i);
    }
  });

  it('Labels values that are classes of a categorical property, and only those', async () => {
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      depthLayers: 5,
      soilPropertyNames: ['texture'],
      featureCount: 2,
      observationsPerLayer: 2,
      useProgressiveObservationValues: true,
    });
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE soil_properties SET classes = $1 WHERE property_name = 'texture'`, [
      JSON.stringify({ '1': { label: 'Clay' }, '2': { label: 'Silty Clay', aliases: ['SiC'] } }),
    ]);

    const filter = await makeFilter(entityManager);
    const results = await new SoilDataStorage().getSoilData({ entityManager, entitlements }, filter, [dataset.slug], 3, undefined, 'value');

    expect(results.map(r => [r.value, r.value_label])).toEqual([
      [1, 'Clay'],
      [2, 'Silty Clay'],
      [3, null],
    ]);
  });

  it('Cursor and sorting should work with fields from different tables', async () => {
    const layers = 5;
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      depthLayers: layers,
      soilPropertyNames: ['prop1'],
      featureCount: 2,
      observationsPerLayer: 2,
    });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filter = await makeFilter(entityManager);
    const limit = 5;

    // Test sorting by min_depth (from layer table) ASC
    const resultsByDepth = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], limit, undefined, 'min_depth');
    expect(resultsByDepth.length).toBe(limit);
    // Verify depths are in ascending order
    for (let i = 0; i < resultsByDepth.length - 1; i++) {
      expect(resultsByDepth[i].min_depth).toBeLessThanOrEqual(resultsByDepth[i + 1].min_depth!);
      const cursor = decodeCursor(resultsByDepth[i].cursor);
      expect(cursor.column).toBe('min_depth');
    }

    // Get next page using cursor
    const moreDepthResults = await sds.getSoilData(
      { entityManager, entitlements },
      filter,
      [dataset.slug],
      limit,
      resultsByDepth[4].cursor,
      'min_depth',
    );
    if (moreDepthResults.length > 0) {
      // Verify next page starts after previous max depth (or same if there are ties)
      expect(moreDepthResults[0].min_depth).toBeGreaterThanOrEqual(resultsByDepth[4].min_depth!);
    }

    // Test sorting by dataset_name (from dataset table) ASC
    const resultsByDataset = await sds.getSoilData(
      { entityManager, entitlements },
      filter,
      [dataset.slug],
      limit,
      undefined,
      'dataset_name',
    );
    expect(resultsByDataset.length).toBe(limit);
    // All results should have the same dataset name
    for (let i = 0; i < resultsByDataset.length; i++) {
      expect(resultsByDataset[i].dataset_name).toBe(dataset.name);
      const cursor = decodeCursor(resultsByDataset[i].cursor);
      expect(cursor.column).toBe('dataset_name');
    }

    // Test sorting by soil_property (from soil_property table) DESC
    const resultsByProperty = await sds.getSoilData(
      { entityManager, entitlements },
      filter,
      [dataset.slug],
      limit,
      undefined,
      '-soil_property',
    );
    expect(resultsByProperty.length).toBe(limit);
    for (let i = 0; i < resultsByProperty.length; i++) {
      const cursor = decodeCursor(resultsByProperty[i].cursor);
      expect(cursor.column).toBe('-soil_property');
    }
    // Verify cursor pagination works with this sort field
    const morePropertyResults = await sds.getSoilData(
      { entityManager, entitlements },
      filter,
      [dataset.slug],
      limit,
      resultsByProperty[4].cursor,
      '-soil_property',
    );
    // Should either have more results or be at the end
    if (morePropertyResults.length > 0) {
      // Verify we got fresh results
      const firstPageIds = resultsByProperty.map(r => r.id);
      const hasNewIds = morePropertyResults.some(r => !firstPageIds.includes(r.id));
      expect(hasNewIds).toBe(true);
    }
  });

  it('Cursor and sorting should work when sort column contains null values', async () => {
    // laboratory_method is null for all synthetic data (no vocabulary values added)
    const { dataset } = await addSyntheticData({
      ...syntheticDataOptions,
      depthLayers: 3,
      soilPropertyNames: ['prop1'],
      featureCount: 2,
      observationsPerLayer: 2,
    });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const filter = await makeFilter(entityManager);
    const limit = 6;

    // Page 1 sorting by laboratory_method DESC (all values are null)
    const page1 = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], limit, undefined, '-laboratory_method');
    expect(page1.length).toBeGreaterThan(0);

    // Page 2: using the last cursor from page 1 must not throw "sort field is not matching cursor"
    const lastCursor = page1[page1.length - 1].cursor;
    const page2 = await sds.getSoilData({ entityManager, entitlements }, filter, [dataset.slug], limit, lastCursor, '-laboratory_method');

    // No row from page 1 should appear on page 2
    const page1Ids = new Set(page1.map(r => r.id));
    for (const row of page2) {
      expect(page1Ids.has(row.id)).toBe(false);
    }
  });

  it('Filtering should work even with an invalid geometry', async () => {
    await addSyntheticData({
      ...syntheticDataOptions,
      spatial_extent: [6.8, 38, 17, 47],
      featureGeometryType: GISDataType.POLYGONAL,
      featureCount: 500,
      squareSide: 0.3,
    });
    const sds = new SoilDataStorage();
    const entityManager = await getEntityManager();
    const results = await sds.filterVector(entityManager, await makeFilter(entityManager, invalidGeometryPayload as MultiPolygon));
    expect(results.length).toBe(1);
  });

  describe('Raster filtering', () => {
    let mockSelectOverview: any;
    beforeEach(async () => {
      await addRasterFilterData();
      await addRasterFilterMappings();
      // Do not reference any overview (they don't exist in test dump)
      mockSelectOverview = jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => {
        return table;
      });
    });

    afterAll(() => {
      mockSelectOverview.mockRestore();
    });

    it.each([
      [[[-80.7811, -33.7413]], [30], 1, 1],
      [[[-80.7811, -33.7413]], [11], 0, 0],
    ])(
      'Filtering using land cover should return expected data points',
      async (featureCoordinates, values, expectedResultCount, expectedFeatureCount) => {
        const tableName = 'land_cover';
        const bbox = [-81, -34, -80, -33];
        const bboxQuery = [-80.7812, -33.7414, -80.781, -33.7412];
        await addSyntheticData({ ...syntheticDataOptions, depthLayers: 1, featureCoordinates, spatial_extent: bbox });
        const sds = new SoilDataStorage();
        const entityManager = await getEntityManager();
        const raster_filters: Record<string, number[]> = {};
        raster_filters[tableName] = values;
        const filterResults = await sds.filterVector(
          entityManager,
          await makeFilter(entityManager, getPolygonFromBbox(bboxQuery), { raster_filters }),
        );
        expect(filterResults.length).toBe(expectedResultCount);
        if (expectedResultCount > 0) {
          expect(filterResults[0].dataset_layer_count).toBe(expectedFeatureCount);
        }
        const datasetResults = await sds.filterVectorDatasets(
          entityManager,
          await makeFilter(entityManager, getPolygonFromBbox(bboxQuery), { raster_filters }),
        );
        expect(datasetResults.length).toBe(filterResults.length);
        if (expectedResultCount > 0) {
          expect(datasetResults[0].id).toBe(filterResults[0].id);
        }
      },
    );

    // Postgres truncates names past 63 characters, so CTEs named after these tables (clipped_<id>) collided
    it('filters by two raster filters whose long ids share their first 55 characters', async () => {
      const entityManager = await getEntityManager();
      const ids = ['v1', 'v2'].map(version => `copernicus_global_land_cover_100m_collection3_discrete_${version}`);
      try {
        for (const id of ids) {
          await entityManager.query(`CREATE TABLE "${id}" (LIKE land_cover INCLUDING ALL)`);
          await entityManager.query(`INSERT INTO "${id}" SELECT * FROM land_cover`);
          await entityManager.query(
            `INSERT INTO raster_filters (id, name, description, mappings, active)
             SELECT $1, name, description, mappings, true FROM raster_filters WHERE id = 'land_cover'`,
            [id],
          );
        }
        resetEnabledRasterFilterTablesCache();
        await addSyntheticData({
          ...syntheticDataOptions,
          depthLayers: 1,
          featureCoordinates: [[-80.7811, -33.7413]],
          spatial_extent: [-81, -34, -80, -33],
        });
        const bboxQuery = getPolygonFromBbox([-80.7812, -33.7414, -80.781, -33.7412]);
        const filter = await makeFilter(entityManager, bboxQuery, { raster_filters: Object.fromEntries(ids.map(id => [id, [30]])) });

        // buildRasterSql
        expect(await new SoilDataStorage().filterVector(entityManager, filter)).toHaveLength(1);

        // getVectorMaskCtes: copies of land_cover, so together they mask as land_cover alone does
        const maskArea = async (maskFilter: typeof filter) => {
          const ctes = await getVectorMaskCtes(entityManager, maskFilter);
          const [{ geom }] = await entityManager.query(`WITH ${renderCtes(ctes, '$1')} SELECT ST_AsGeoJSON(geom)::json AS geom FROM aoi`, [
            maskFilter.geometryIds,
          ]);
          return turf.area(geom);
        };
        const landCoverOnly = await makeFilter(entityManager, bboxQuery, { raster_filters: { land_cover: [30] } });
        expect(await maskArea(filter)).toBeCloseTo(await maskArea(landCoverOnly));
      } finally {
        for (const id of ids) {
          await entityManager.query(`DROP TABLE IF EXISTS "${id}"`);
        }
      }
    });

    it.each([
      [[-81, -34, -80, -33], 1, [0, 90, 20, 60, 112, 30, 80, 126, 200, 116], [6777]],
      [[-82, -35, -81, -32], 1, [200], []],
    ])(
      'Filtering when having raster filters enabled should return all available raster options',
      async (bbox, expectedResultCount, expectedLandCoverOptions: number[], expectedSoilGroupsOptions: number[]) => {
        await addSyntheticData({ ...syntheticDataOptions, depthLayers: 1, featureCount: 100, spatial_extent: bbox });
        const sds = new SoilDataStorage();
        const entityManager = await getEntityManager();
        const results = await sds.getRasterCoverage(entityManager, await makeFilter(entityManager, getPolygonFromBbox(bbox)));
        if (expectedResultCount > 0) {
          expect((results['land_cover'] as number[])?.sort((a: number, b: number) => a - b)).toEqual(
            expectedLandCoverOptions.sort((a: number, b: number) => a - b),
          );
          expect((results['soil_groups'] as number[])?.sort((a: number, b: number) => a - b)).toEqual(
            expectedSoilGroupsOptions.sort((a: number, b: number) => a - b),
          );
        }
        // Disable raster filters and check that no option is returned
        await entityManager.query('UPDATE raster_filters SET active = false');
        resetEnabledRasterFilterTablesCache();

        const resultsNoRasterFilters = await sds.getRasterCoverage(
          entityManager,
          await makeFilter(entityManager, getPolygonFromBbox(bbox)),
        );
        expect(resultsNoRasterFilters['land_cover']).toBeUndefined();
        expect(resultsNoRasterFilters['soil_groups']).toBeUndefined();
      },
    );

    // A point lookup's AOI is an H3 res-10 cell (~0.015 km²), smaller than a 1 km soil groups pixel,
    // so it rarely holds a pixel centre: coverage must count every pixel the AOI touches (SP-6132).
    it.each([
      // ~120 m square inside one 30" pixel, away from its centre (-80.779167, -33.7375)
      ['soil_groups', [-80.7817, -33.741, -80.7805, -33.74], [6777]],
      // ~40 m square around a corner of four land cover pixels, holding none of their centres
      ['land_cover', [-80.78095, -33.74524, -80.78055, -33.74484], [20, 30]],
    ])(
      'reports the %s values of every pixel an AOI smaller than a pixel touches, though it holds no pixel centre',
      async (table, bbox, expected) => {
        const entityManager = await getEntityManager();
        const results = await new SoilDataStorage().getRasterCoverage(
          entityManager,
          await makeFilter(entityManager, getPolygonFromBbox(bbox)),
        );
        expect([...results[table]].sort((a, b) => a - b)).toEqual(expected);
      },
    );

    it.each([
      [
        [
          [
            [-80.722896453120683, -33.772227648792125],
            [-80.722896453120683, -33.768670417531609],
            [-80.717031828610118, -33.768670417531609],
            [-80.717031828610118, -33.772227648792125],
            [-80.722896453120683, -33.772227648792125],
          ],
        ],
        'land_cover',
        [30, 60, 200],
      ],
      [
        [
          [
            [-80.79169849775391, -34.00175191246698],
            [-79.98963031915663, -34.00175191246698],
            [-79.98963031915663, -26.110457643667253],
            [-80.79169849775391, -26.110457643667253],
            [-80.79169849775391, -34.00175191246698],
          ],
        ],
        'soil_groups',
        [6776, 6777],
      ],
    ])(
      'Filtering with small area should return only overlapping raster values',
      async (filteringCoords: number[][][], raster_filter: string, values: number[]) => {
        // Dataset spatial_extent
        const bbox = [-81, -34, -80, -33];
        // Filtering rectangle: it overlaps a small portion of the test tile containing 3 values
        const filteringRectangle = {
          coordinates: filteringCoords,
          type: 'Polygon',
        };
        await addSyntheticData({
          ...syntheticDataOptions,
          depthLayers: 1,
          featureCoordinates: [
            // Array with one polygon
            filteringRectangle.coordinates,
          ],
          featureGeometryType: GISDataType.POLYGONAL,
          spatial_extent: bbox,
        });
        const sds = new SoilDataStorage();
        const entityManager = await getEntityManager();
        const results = await sds.getRasterCoverage(entityManager, await makeFilter(entityManager, filteringRectangle as Polygon));
        expect((results[raster_filter] as number[])?.sort((a: number, b: number) => a - b)).toEqual(values);
      },
    );

    it('Filtering with big area should return all the raster values', async () => {
      // Dataset spatial_extent
      const bbox = [-81, -34, -80, -33];
      // Filtering rectangle (almost entire world)
      const filteringRectangle = {
        coordinates: [
          [
            [-162, 75],
            [-162, -51],
            [175, -51],
            [175, 75],
            [-162, 75],
          ],
        ],
        type: 'Polygon',
      };
      await addSyntheticData({
        ...syntheticDataOptions,
        depthLayers: 1,
        featureCoordinates: [
          // Array with one polygon
          filteringRectangle.coordinates,
        ],
        featureGeometryType: GISDataType.POLYGONAL,
        spatial_extent: bbox,
      });
      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const results = await sds.getRasterCoverage(entityManager, await makeFilter(entityManager, filteringRectangle as Polygon));
      expect(Object.keys(results).length).toBe(2);
      expect((results['land_cover'] as number[])?.sort((a: number, b: number) => a - b)).toEqual([
        0, 20, 30, 40, 50, 60, 70, 80, 90, 100, 111, 112, 113, 114, 115, 116, 121, 122, 123, 124, 125, 126, 200,
      ]);
      expect((results['soil_groups'] as number[])?.sort((a: number, b: number) => a - b)).toEqual([
        6567, 6576, 6578, 6582, 6584, 6772, 6776, 6777, 6782, 7076, 7082, 7171, 7176, 7189, 7283, 7583, 7680, 7686, 7688, 7884, 8072, 8076,
        8084, 8090, 8271, 8284, 8367, 8378, 8384, 8467, 8577, 8682,
      ]);
    });

    it.each([
      [{}, filteringMaskCoordinates], // No parameters, mask is filling all the rectangle
      [
        { raster_filters: { land_cover: [30] } },
        [
          [-80.719246032, -33.785714286],
          [-80.719246032, -33.786706349],
          [-80.720238095, -33.786706349],
          [-80.720238095, -33.785714286],
          [-80.719246032, -33.785714286],
        ],
      ],
      [
        { raster_filters: { land_cover: [60] } },
        [
          [-80.721933926, -33.783977188],
          [-80.718253968, -33.783977188],
          [-80.718253968, -33.785714286],
          [-80.720238095, -33.785714286],
          [-80.720238095, -33.787698413],
          [-80.721933926, -33.787698413],
          [-80.721933926, -33.783977188],
        ],
      ],
      [
        { raster_filters: { land_cover: [200] } },
        [
          [-80.721933926, -33.787698413],
          [-80.720238095, -33.787698413],
          [-80.720238095, -33.786706349],
          [-80.719246032, -33.786706349],
          [-80.719246032, -33.785714286],
          [-80.718253968, -33.785714286],
          [-80.718253968, -33.783977188],
          [-80.717474913, -33.783977188],
          [-80.717474913, -33.788328755],
          [-80.721933926, -33.788328755],
          [-80.721933926, -33.787698413],
        ],
      ],
      [{ raster_filters: { land_cover: [30, 60, 200] } }, filteringMaskCoordinates], // All values, mask is filling all the rectangle
    ])('Expected vector mask should be returned from a rectangle covering three raster values', async (parameters, expectedPolygon) => {
      // Filtering rectangle
      const filteringRectangle = {
        coordinates: [filteringMaskCoordinates],
        type: 'Polygon',
      };
      const entityManager = await getEntityManager();
      const filter = await makeFilter(entityManager, filteringRectangle as Polygon, parameters as FilterCriteria);
      // The AOI matchRasterLayers resolves when raster filters are present, as GeoJSON
      const ctes = await getVectorMaskCtes(entityManager, filter);
      const [{ geom: polygon }] = await entityManager.query(
        `WITH ${renderCtes(ctes, '$1')} SELECT ST_AsGeoJSON(geom)::json AS geom FROM aoi`,
        [filter.geometryIds],
      );
      expect(turf.area(polygon)).toEqual(turf.area({ type: 'Polygon', coordinates: [expectedPolygon] }));
    });
  });

  describe('Raster data filtering', () => {
    let mockSelectOverview: any;
    beforeEach(() => {
      // Do not reference any overview (they don't exist in test dump)
      mockSelectOverview = jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => {
        return table;
      });
    });

    afterAll(() => {
      mockSelectOverview.mockRestore();
    });

    afterAll(() => {
      const dir = process.env.LOCAL_STORAGE_ROOT_FOLDER!;
      for (const file of fs.readdirSync(dir)) {
        if (file.endsWith('_cog.tif')) {
          fs.unlinkSync(path.join(dir, file));
        }
      }
    });

    const rasterCoordinates = [
      [-82, -35],
      [-82, -33],
      [-80, -33],
      [-80, -35],
      [-82, -35],
    ];

    it('Filtering raster data should return a dataset when geometry intersects with its footprint', async () => {
      await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'private' });
      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      // Filtering rectangle
      const filteringRectangle: Polygon = {
        coordinates: [rasterCoordinates],
        type: 'Polygon',
      };
      const results = await sds.filterRaster(entityManager, await makeFilter(entityManager, filteringRectangle));
      expect(results).toHaveLength(1);
      expect(results[0].raster_layer_count).toBe(1);
      // ingestRaster upserts without setting visibility so the DB default ('private') applies
      expect(results[0].visibility).toBe('private');
    });

    it('Filtering raster data should return empty array when geometry does not intersect any raster layer', async () => {
      await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED });
      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const results = await sds.filterRaster(entityManager, await makeFilter(entityManager, getPolygonFromBbox([170, 80, 171, 81])));
      expect(results).toHaveLength(0);
    });

    it.each([
      [{ min_depth: 0, max_depth: 30 }, { min_depth: 100 }, 0],
      [{ min_depth: 5, max_depth: 15 }, { min_depth: 5, max_depth: 15 }, 1],
      [{ reference_period_start: '2010-01-01', reference_period_stop: '2015-12-31' }, { min_sampling_date: '2020-01-01' }, 0],
      [
        { reference_period_start: '2010-01-01', reference_period_stop: '2020-12-31' },
        { min_sampling_date: '2015-01-01', max_sampling_date: '2018-01-01' },
        1,
      ],
      // A Partial date stands for the whole year or month it names
      [{ reference_period_start: '2010', reference_period_stop: '2015' }, { min_sampling_date: '2015-03-01' }, 1],
      [{ reference_period_start: '2010', reference_period_stop: '2015' }, { min_sampling_date: '2016-01-01' }, 0],
      [{ reference_period_start: '2016-05', reference_period_stop: '2020' }, { max_sampling_date: '2016' }, 1],
      [{ reference_period_start: '2016-05', reference_period_stop: '2020' }, { max_sampling_date: '2016-04-30' }, 0],
    ])('Filtering with criteria: layer=%j filter=%j should return %i result(s)', async (layerFields, filter, expectedCount) => {
      await addRasterData(undefined, { layerFields, dataset_status: IngestionStatus.PUBLISHED });
      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const results = await sds.filterRaster(
        entityManager,
        await makeFilter(entityManager, getPolygonFromBbox([-179.9, -89.9, 179.9, 89.9]), filter),
      );
      expect(results).toHaveLength(expectedCount);
    });

    // Dataset fallback (ADR 0058): bounds a Raster Layer did not record are matched and reported on its Dataset's
    it.each([
      [{ min_sampling_date: '2012-01-01' }, 1],
      [{ max_sampling_date: '2009-12-31' }, 0],
      [{ min_depth: 150 }, 1],
      [{ min_depth: 250 }, 0],
    ])('Filtering raster data falls back on the Dataset period and depth (%j)', async (filter, expectedCount) => {
      const rasterLayer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED });
      const entityManager = await getEntityManager();
      await entityManager.query(
        `UPDATE datasets SET reference_period_start = '2010', reference_period_stop = '2015', soil_depth = '{"min": 0, "max": 200}'
         WHERE id = $1`,
        [rasterLayer.dataset_id],
      );
      const sds = new SoilDataStorage();
      const results = await sds.filterRaster(
        entityManager,
        await makeFilter(entityManager, getPolygonFromBbox([-179.9, -89.9, 179.9, 89.9]), filter),
      );
      expect(results).toHaveLength(expectedCount);
      if (expectedCount > 0) {
        expect(results[0]).toMatchObject({ min_sampling_date: '2010', max_sampling_date: '2015', min_depth: 0, max_depth: 200 });
      }
    });

    it.each([
      ['private', 'private', 1],
      ['private', 'public', 0],
      ['public', 'public', 1],
      ['public', 'private', 0],
    ])(
      'Filtering raster data with dataset visibility %s and criterion %s should return %i result(s)',
      async (datasetVisibility, criterion, expectedCount) => {
        await addRasterData(undefined, {
          dataset_status: IngestionStatus.PUBLISHED,
          visibility: datasetVisibility as 'public' | 'private',
        });
        const sds = new SoilDataStorage();
        const entityManager = await getEntityManager();
        const filteringRectangle: Polygon = {
          coordinates: [rasterCoordinates],
          type: 'Polygon',
        };
        const results = await sds.filterRaster(
          entityManager,
          await makeFilter(entityManager, filteringRectangle, { visibility: criterion as 'public' | 'private' }),
        );
        expect(results).toHaveLength(expectedCount);
      },
    );

    it('Filtering raster data should aggregate multiple layers from the same dataset into one summary', async () => {
      await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED });
      // A second *file*, not the same one again: a raster layer is identified by (file, band),
      // so two layers differing only in reference period cannot come from one band of one file.
      await addRasterData(writableAsset('raster/bdod_5-15cm_mean.tif'), {
        layerFields: { reference_period_start: '2010-01-01', reference_period_stop: '2020-12-31' },
        dataset_status: IngestionStatus.PUBLISHED,
      });
      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const filteringRectangle: Polygon = {
        coordinates: [rasterCoordinates],
        type: 'Polygon',
      };
      const results = await sds.filterRaster(entityManager, await makeFilter(entityManager, filteringRectangle));
      expect(results).toHaveLength(1);
      expect(results[0].raster_layer_count).toBe(2);
    });

    describe('Filtering raster data with raster_filters', () => {
      beforeEach(async () => {
        await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED });
        await addRasterFilterData();
        await addRasterFilterMappings();
      });

      it('Should call getVectorMaskCtes when raster_filters are present', async () => {
        const spy = jest.spyOn(FilteringMasksModule, 'getVectorMaskCtes');
        const sds = new SoilDataStorage();
        const entityManager = await getEntityManager();
        await sds.filterRaster(
          entityManager,
          await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]), { raster_filters: { land_cover: [30] } }),
        );
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
      });

      it.each([
        [[30], 1, true],
        [[40], 0, true],
        [[30], 1, false],
        [[40], 1, false],
      ])(
        'For raster_filter.land_cover value %j → %i raster dataset(s) should be returned (filterIsActive=%s)',
        async (landCoverValues, expectedCount, filterIsActive) => {
          const sds = new SoilDataStorage();
          const entityManager = await getEntityManager();
          await entityManager.query(`UPDATE raster_filters SET active = ${filterIsActive}`);
          resetEnabledRasterFilterTablesCache();
          const results = await sds.filterRaster(
            entityManager,
            await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]), { raster_filters: { land_cover: landCoverValues } }),
          );
          expect(results).toHaveLength(expectedCount);
        },
      );
    });
  });

  describe('getRasterLayers', () => {
    it('returns the real file path and the source epsg from file metadata — neither clobbering the other', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });
      const entityManager = await getEntityManager();
      await entityManager.query(`UPDATE files SET metadata = jsonb_set(coalesce(metadata, '{}'::jsonb), '{epsg}', '3857') WHERE id = $1`, [
        layer.file.id,
      ]);

      const sds = new SoilDataStorage();
      const filter = await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]));
      const { layers } = await sds.getRasterLayers({ entityManager, entitlements }, filter, [layer.dataset.slug]);

      expect(layers).toHaveLength(1);
      expect(layers[0]!.path).toBe(layer.file.file_path);
      expect(layers[0]!.epsg).toBe(3857);
    });

    it('omits epsg when the file has none recorded, rather than defaulting it to a wrong value', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });

      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const filter = await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]));
      const { layers } = await sds.getRasterLayers({ entityManager, entitlements }, filter, [layer.dataset.slug]);

      expect(layers).toHaveLength(1);
      expect(layers[0]!.epsg).toBeUndefined();
    });

    it.each([
      [true, true],
      [false, false],
    ])('returns is_categorical=%s as recorded on the layer', async (isCategorical, expected) => {
      const layer = await addRasterData(undefined, {
        dataset_status: IngestionStatus.PUBLISHED,
        visibility: 'public',
        layerFields: { isCategorical },
      });

      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const filter = await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]));
      const { layers } = await sds.getRasterLayers({ entityManager, entitlements }, filter, [layer.dataset.slug]);

      expect(layers).toHaveLength(1);
      expect(layers[0]!.is_categorical).toBe(expected);
    });

    it.each([
      ['2015-03-01', 1],
      ['2016-01-01', 0],
    ])('matches a reference period stopping in 2015 as the whole year, for a range from %s', async (minSamplingDate, expected) => {
      const layer = await addRasterData(undefined, {
        dataset_status: IngestionStatus.PUBLISHED,
        visibility: 'public',
        layerFields: { reference_period_start: '2010', reference_period_stop: '2015' },
      });

      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const filter = await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]), { min_sampling_date: minSamplingDate });
      const { layers } = await sds.getRasterLayers({ entityManager, entitlements }, filter, [layer.dataset.slug]);

      expect(layers).toHaveLength(expected);
    });

    it('returns the Raster Layers of a Dataset that is not Published to a Privileged caller only (docs/adr/0057)', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.LOADED, visibility: 'public' });

      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const filter = await makeFilter(entityManager, getPolygonFromBbox([-82, -35, -80, -33]));
      const slugs = [layer.dataset.slug];
      const anonymous = { entityManager, entitlements };
      const admin = { entityManager, entitlements, token: { isDataAdmin: true } as Token };

      expect((await sds.getRasterLayers(anonymous, filter, slugs)).layers).toHaveLength(0);
      expect(await sds.getRasterLayerCount(anonymous, filter, slugs)).toBe(0);
      expect((await sds.getRasterLayers(admin, filter, slugs)).layers).toHaveLength(1);
      expect(await sds.getRasterLayerCount(admin, filter, slugs)).toBe(1);
    });
  });

  describe('getRasterLayerAssets', () => {
    it('groups Raster Layer Assets by raster_layer_id, joined with their file', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });
      const manual = await addFile('manual.pdf');
      const companion = await addFile('companion.pdf');
      await addAssetToRasterLayer(layer.id, manual.id);
      await addAssetToRasterLayer(layer.id, companion.id);

      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const grouped = await sds.getRasterLayerAssets({ entityManager, entitlements } as any, [layer.id]);

      const assets = grouped.get(layer.id) ?? [];
      expect(assets).toHaveLength(2);
      expect(assets.map(a => a.file_id).sort()).toEqual([companion.id, manual.id].sort());
      expect(assets.map(a => a.name).sort()).toEqual(['companion.pdf', 'manual.pdf']);
      expect(assets.every(a => a.raster_layer_id === layer.id)).toBe(true);
    });

    it('returns an empty list for a layer with zero assets, not an error', async () => {
      const layer = await addRasterData(undefined, { dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });

      const sds = new SoilDataStorage();
      const entityManager = await getEntityManager();
      const grouped = await sds.getRasterLayerAssets({ entityManager, entitlements } as any, [layer.id]);

      expect(grouped.get(layer.id) ?? []).toHaveLength(0);
    });
  });
});

describe('getEnabledRasterFilterTables', () => {
  beforeEach(async () => {
    await addRasterFilterData();
    await addRasterFilterMappings();
  });

  it('reads on the pool manager', async () => {
    const tables = await getEnabledRasterFilterTables(await getEntityManager());
    expect(tables.map(t => t.id).sort()).toEqual(['land_cover', 'soil_groups']);
  });

  it('carries each filter resolution for the overview choice', async () => {
    await (await getEntityManager()).query("UPDATE raster_filters SET resolution_m = 928 WHERE id = 'soil_groups'");
    const tables = await getEnabledRasterFilterTables(await getEntityManager());
    expect(tables.find(t => t.id === 'soil_groups')).toEqual({ id: 'soil_groups', resolutionM: 928 });
    expect(tables.find(t => t.id === 'land_cover')).toEqual({ id: 'land_cover', resolutionM: null });
  });

  // An uncommitted change is visible only on the transaction's own connection, so this fails if
  // the read takes a second pooled connection (which deadlocks an exhausted pool).
  it("reads on the caller's transaction rather than a connection of its own", async () => {
    const queryRunner = (await getDataSource()).createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await queryRunner.query("UPDATE raster_filters SET active = false WHERE id = 'land_cover'");
      expect((await getEnabledRasterFilterTables(queryRunner.manager)).map(t => t.id)).toEqual(['soil_groups']);
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  });
});
