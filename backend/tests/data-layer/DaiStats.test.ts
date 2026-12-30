import { describe, it, expect, beforeEach, afterAll, jest } from '@jest/globals';
import { Polygon } from 'geojson';
import { getEntityManager } from '../../src/utils/data-source';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import { addDatasetLayer, addLayer, addSyntheticData, syntheticDataOptions } from '../../src/utils/mock';
import SoilDataStorage from '../../src/data-layer/SoilDataStorage';
import { getDaiPointDataPrecomputed, isPrecomputableDaiParameters, refreshDaiStats } from '../../src/data-layer/DaiStats';
import * as RasterUtilsModule from '../../src/utils/raster';
import DatasetService from '../../src/services/DatasetService';
import FilterService from '../../src/services/FilterService';
import JobService from '../../src/services/JobService';
import { RequestData } from '../../src/interfaces/RequestData';
import { Token } from '../../src/interfaces/Token';
import { IngestionStatus } from '../../src/types/data';
import { FilterCriteria } from '../../src/interfaces/DatasetFilter';
import { addRasterFilterData, addRasterFilterMappings, makeFilter, STARTING_DEPTH_RANGE_SET } from '../helper';

const worldBbox: [number, number, number, number] = [0, 0, 1, 1];
const worldPolygon: Polygon = getPolygonFromBbox(worldBbox);

const getRequestData = async (): Promise<RequestData> => ({
  entityManager: await getEntityManager(),
  token: { sub: 'tests' } as Token,
  entitlements: {},
});

const statsCount = async (): Promise<number> => {
  const entityManager = await getEntityManager();
  const [{ count }] = await entityManager.query('SELECT COUNT(*)::int AS count FROM feature_dai_stats');
  return count;
};

const statsRowFor = async (featureId: string) => {
  const entityManager = await getEntityManager();
  const rows = await entityManager.query(
    `SELECT num_soil_properties, num_props_below_30, num_dated_layers, num_distinct_years
     FROM feature_dai_stats WHERE feature_id = $1`,
    [featureId],
  );
  return rows[0];
};

describe('isPrecomputableDaiParameters', () => {
  it('treats empty parameters as precomputable', () => {
    expect(isPrecomputableDaiParameters({})).toBe(true);
  });

  it('ignores raster_filters — the fast path applies them as an AOI mask', () => {
    expect(isPrecomputableDaiParameters({ raster_filters: {} })).toBe(true);
    expect(isPrecomputableDaiParameters({ raster_filters: { land_cover: [] } })).toBe(true);
    expect(isPrecomputableDaiParameters({ raster_filters: { land_cover: [1, 2] } })).toBe(true);
  });

  it('treats any count-affecting criterion as not precomputable, including explicit nulls', () => {
    expect(isPrecomputableDaiParameters({ soil_properties: ['ph'] })).toBe(false);
    expect(isPrecomputableDaiParameters({ data_types: [] })).toBe(false);
    expect(isPrecomputableDaiParameters({ min_sampling_date: null })).toBe(false);
    expect(isPrecomputableDaiParameters({ max_depth: 30 })).toBe(false);
    expect(isPrecomputableDaiParameters({ horizons: [null] })).toBe(false);
    expect(isPrecomputableDaiParameters({ licenses: ['cc-by'] })).toBe(false);
    expect(isPrecomputableDaiParameters({ visibility: 'public' })).toBe(false);
    expect(isPrecomputableDaiParameters({ depth_ranges: [{ min_depth: 0, max_depth: 30 }], depth_range_set_id: 1 })).toBe(false);
    expect(isPrecomputableDaiParameters({ depth_ranges: [null], depth_range_set_id: 1 })).toBe(false);
  });
});

describe('refreshDaiStats + getDaiPointDataPrecomputed', () => {
  it('full refresh reproduces the live getDaiPointData results', async () => {
    await addSyntheticData({
      ...syntheticDataOptions,
      id: 1,
      featureCount: 2,
      featureCoordinates: [
        [0.1, 0.1],
        [0.2, 0.2],
      ],
      depthLayers: 5,
      soilPropertyNames: ['prop_a', 'prop_b'],
    });
    await addSyntheticData({
      ...syntheticDataOptions,
      id: 2,
      featureCount: 1,
      featureCoordinates: [[0.3, 0.35]],
      depthLayers: 2,
      soilPropertyNames: ['prop_c'],
    });

    const entityManager = await getEntityManager();
    const sds = new SoilDataStorage();
    const filter = await makeFilter(entityManager, worldPolygon, {});
    const legacy = await sds.getDaiPointData(entityManager, filter, worldBbox);

    await refreshDaiStats(entityManager);
    const precomputed = await getDaiPointDataPrecomputed(entityManager, [], worldBbox, {}, 0);

    const byLon = (a: { lon: number }, b: { lon: number }) => a.lon - b.lon;
    expect(precomputed).toHaveLength(3);
    expect([...precomputed].sort(byLon)).toEqual([...legacy].sort(byLon));
  });

  it('returns only features whose centroid falls inside the AOI', async () => {
    await addSyntheticData({
      ...syntheticDataOptions,
      id: 3,
      featureCount: 2,
      featureCoordinates: [
        [0.1, 0.1],
        [0.8, 0.8],
      ],
    });
    const entityManager = await getEntityManager();
    await refreshDaiStats(entityManager);

    const rows = await getDaiPointDataPrecomputed(entityManager, [], [0, 0, 0.5, 0.5], {}, 0);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.lon).toBeCloseTo(0.1);
    expect(rows[0]!.lat).toBeCloseTo(0.1);
  });

  it('scoped refresh only recomputes features of the given datasets', async () => {
    const entityManager = await getEntityManager();
    const a = await addSyntheticData({ ...syntheticDataOptions, id: 1, featureCount: 1, featureCoordinates: [[0.1, 0.1]] });
    await refreshDaiStats(entityManager, [a.dataset.id]);
    expect(await statsCount()).toBe(1);

    const b = await addSyntheticData({
      ...syntheticDataOptions,
      id: 2,
      featureCount: 1,
      featureCoordinates: [[0.2, 0.2]],
      soilPropertyNames: ['prop_b'],
    });
    // b is not refreshed yet, so its feature must not appear
    expect(await statsCount()).toBe(1);

    await refreshDaiStats(entityManager, [b.dataset.id]);
    expect(await statsCount()).toBe(2);
  });

  it('excludes raster datasets like getDaiPointData does', async () => {
    const entityManager = await getEntityManager();
    const a = await addSyntheticData({ ...syntheticDataOptions, id: 4, featureCount: 1, featureCoordinates: [[0.4, 0.4]] });
    await entityManager.query(`UPDATE datasets SET gis_datatype = 'raster' WHERE id = $1`, [a.dataset.id]);

    await refreshDaiStats(entityManager);
    expect(await statsCount()).toBe(0);
  });

  it('excludes datasets that are not PUBLISHED', async () => {
    const entityManager = await getEntityManager();
    const a = await addSyntheticData({ ...syntheticDataOptions, id: 8, featureCount: 1, featureCoordinates: [[0.45, 0.45]] });
    await entityManager.query(`UPDATE datasets SET status = 'PENDING' WHERE id = $1`, [a.dataset.id]);

    await refreshDaiStats(entityManager);
    expect(await statsCount()).toBe(0);
  });

  it('updateDataset enqueues a refresh job on unpublish and republish', async () => {
    // The refresh itself is async (REFRESH_DAI_STATS queue); here the enqueue is
    // mocked and replayed synchronously to verify the rollup effect end to end
    const createJobSpy = jest.spyOn(JobService.prototype, 'createJob').mockResolvedValue({} as never);
    const a = await addSyntheticData({ ...syntheticDataOptions, id: 9, featureCount: 1, featureCoordinates: [[0.55, 0.55]] });
    const entityManager = await getEntityManager();
    await refreshDaiStats(entityManager);
    expect(await statsCount()).toBe(1);

    const datasetService = new DatasetService();
    await datasetService.updateDataset(await getRequestData(), a.dataset.slug, { status: IngestionStatus.PENDING });
    expect(createJobSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ dataset_ids: [a.dataset.id] }),
      // startAfter delays the job past the enqueuing transaction's commit
      expect.objectContaining({ startAfter: expect.any(Number) }),
    );
    await refreshDaiStats(entityManager, [a.dataset.id]);
    expect(await statsCount()).toBe(0);

    await datasetService.updateDataset(await getRequestData(), a.dataset.slug, { status: IngestionStatus.PUBLISHED });
    expect(createJobSpy).toHaveBeenCalledTimes(2);
    await refreshDaiStats(entityManager, [a.dataset.id]);
    expect(await statsCount()).toBe(1);

    createJobSpy.mockRestore();
  });

  it('dataset soft-delete recomputes shared features and drops exclusive ones', async () => {
    // Feature (0.5, 0.5) belongs to dataset A (one undeep 2021 layer) and, via an
    // extra dataset_layer, to dataset B (a 0-50cm 2023 layer) — B also has its own
    // feature at (0.6, 0.6).
    const a = await addSyntheticData({
      ...syntheticDataOptions,
      id: 1,
      featureCount: 1,
      featureCoordinates: [[0.5, 0.5]],
      soilPropertyNames: ['prop_a'],
    });
    const b = await addSyntheticData({
      ...syntheticDataOptions,
      id: 2,
      featureCount: 1,
      featureCoordinates: [[0.6, 0.6]],
      soilPropertyNames: ['prop_b'],
    });
    const sharedFeature = a.features![0]!;
    const extraLayer = await addLayer(undefined, '2023-06-01', 0, 50, 'X');
    await addDatasetLayer(b.dataset.id, extraLayer.id, sharedFeature.id, b.soilProperties[0]!.id);

    const entityManager = await getEntityManager();
    await refreshDaiStats(entityManager);
    expect(await statsCount()).toBe(2);
    expect(await statsRowFor(sharedFeature.id)).toEqual({
      num_soil_properties: 2, // prop_a (A) + prop_b (B)
      num_props_below_30: 1, // only the 0-50cm layer goes below 30
      num_dated_layers: 2,
      num_distinct_years: 2, // 2021 (A) + 2023 (extra layer)
    });

    // deleteDataset with syncDaiRefresh (the bulk-delete path) soft-deletes and
    // refreshes the rollup for A's features inline
    await new DatasetService().deleteDataset(await getRequestData(), a.dataset.slug, true);

    expect(await statsCount()).toBe(2); // shared feature survives with B-only counts
    expect(await statsRowFor(sharedFeature.id)).toEqual({
      num_soil_properties: 1,
      num_props_below_30: 1,
      num_dated_layers: 1,
      num_distinct_years: 1,
    });
  });

  it('drops features left with no qualifying data after a soft-delete', async () => {
    const a = await addSyntheticData({ ...syntheticDataOptions, id: 5, featureCount: 1, featureCoordinates: [[0.7, 0.7]] });
    const entityManager = await getEntityManager();
    await refreshDaiStats(entityManager);
    expect(await statsCount()).toBe(1);

    await new DatasetService().deleteDataset(await getRequestData(), a.dataset.slug, true);
    expect(await statsCount()).toBe(0);
  });
});

describe('getDaiPointDataPrecomputed with raster filters', () => {
  let mockSelectOverview: jest.SpiedFunction<typeof RasterUtilsModule.selectOverviewTable>;

  beforeEach(async () => {
    await addRasterFilterData();
    await addRasterFilterMappings();
    // Do not reference any overview (they don't exist in test dump)
    mockSelectOverview = jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => table);
  });

  afterAll(() => {
    mockSelectOverview.mockRestore();
  });

  // The point feature at [-80.7811, -33.7413] sits on a land_cover pixel with
  // value 30 (same fixture as the SoilDataStorage raster filtering tests).
  it.each([
    [[30], 1],
    [[11], 0],
  ])('applies land cover values %p as an AOI mask (%p features)', async (values, expectedCount) => {
    const bboxQuery: [number, number, number, number] = [-80.7812, -33.7414, -80.781, -33.7412];
    await addSyntheticData({
      ...syntheticDataOptions,
      depthLayers: 1,
      featureCoordinates: [[-80.7811, -33.7413]],
      spatial_extent: [-81, -34, -80, -33],
    });
    const entityManager = await getEntityManager();
    await refreshDaiStats(entityManager);

    const raster_filters = { land_cover: values };
    const precomputed = await getDaiPointDataPrecomputed(entityManager, [], bboxQuery, { raster_filters }, 1_000);
    expect(precomputed).toHaveLength(expectedCount);

    // Point features must match the legacy per-feature pixel test exactly
    const sds = new SoilDataStorage();
    const aoi = getPolygonFromBbox(bboxQuery);
    const legacy = await sds.getDaiPointData(entityManager, await makeFilter(entityManager, aoi, { raster_filters }), bboxQuery);
    expect(precomputed).toEqual(legacy);
  });
});

describe('getDaiPointData with depth_ranges', () => {
  /**
   * One feature, one Soil Property per Layer, so num_soil_properties counts the Layers that match. The Dataset's
   * soil_depth is 0–10 (one synthetic depth layer). Under the starting set {0,30,100,200}:
   *   p_0_10 (0–10) → 0–30;  p_20_60 (20–60) → 30–100;  p_0_300 (0–300) → none;  p_no_depth → the Dataset's, 0–30.
   */
  const addLayers = async () => {
    const synthetic = await addSyntheticData({
      ...syntheticDataOptions,
      id: 1,
      featureCount: 1,
      featureCoordinates: [[0.5, 0.5]],
      depthLayers: 1,
      soilPropertyNames: ['p_0_10', 'p_20_60', 'p_0_300', 'p_no_depth'],
    });
    const feature = synthetic.features![0]!;
    const [, p2060, p0300, pNoDepth] = synthetic.soilProperties;
    const add = async (propertyId: string, minDepth?: number, maxDepth?: number) => {
      const layer = await addLayer(undefined, '2021-01-01', minDepth, maxDepth);
      await addDatasetLayer(synthetic.dataset.id, layer.id, feature.id, propertyId);
    };
    await add(p2060!.id, 20, 60);
    await add(p0300!.id, 0, 300);
    await add(pNoDepth!.id);
  };

  const propertyCount = async (parameters: FilterCriteria): Promise<number> => {
    const entityManager = await getEntityManager();
    const rows = await new SoilDataStorage().getDaiPointData(
      entityManager,
      await makeFilter(entityManager, worldPolygon, parameters),
      worldBbox,
    );
    return rows[0]?.num_soil_properties ?? 0;
  };

  const R = (min_depth: number, max_depth: number | null) => ({ min_depth, max_depth });
  const onStartingSet = (depth_ranges: NonNullable<FilterCriteria['depth_ranges']>): FilterCriteria => ({
    depth_ranges,
    depth_range_set_id: STARTING_DEPTH_RANGE_SET.id,
  });

  it.each([
    ['0–30, a Layer with no depth taking its Dataset range', [R(0, 30)], 2],
    ['30–100', [R(30, 100)], 1],
    ['null, a Layer with depth but no range', [null], 1],
    ['100–200', [R(100, 200)], 0],
    ['0–30 and null', [R(0, 30), null], 3],
  ])('matches %s', async (_, depthRanges, expected) => {
    await addLayers();
    expect(await propertyCount(onStartingSet(depthRanges))).toBe(expected);
  });

  it("works out ranges under the Filter's own set, not the active one", async () => {
    await addLayers();
    const entityManager = await getEntityManager();
    await entityManager.query(`UPDATE depth_range_sets SET is_active = false, superseded_at = now() WHERE is_active`);
    const [{ id: newSetId }] = await entityManager.query(
      `INSERT INTO depth_range_sets (edges, is_active, activated_at) VALUES ('{0,50}', true, now()) RETURNING id`,
    );
    expect(await propertyCount(onStartingSet([R(30, 100)]))).toBe(1);
    // Under {0,50}, 0–10, 20–60 and the no-depth Layer (0–10) are all in 0–50; 0–300 is in 50+
    expect(await propertyCount({ depth_ranges: [R(0, 50)], depth_range_set_id: newSetId })).toBe(3);
  });

  it('fails rather than drop the criterion when the set was not loaded', async () => {
    await addLayers();
    const entityManager = await getEntityManager();
    const filter = await makeFilter(entityManager, worldPolygon, onStartingSet([R(0, 30)]));
    await expect(new SoilDataStorage().getDaiPointData(entityManager, { ...filter, depthRangeSet: null }, worldBbox)).rejects.toThrow(
      'Depth Range Set 1 of a Filter',
    );
  });
});

describe('FilterService.getDai routing', () => {
  const filterService = new FilterService();
  const resolution = 5;

  it('serves unfiltered requests from the precomputed stats', async () => {
    await addSyntheticData({ ...syntheticDataOptions, id: 6, featureCount: 1, featureCoordinates: [[0.25, 0.25]] });
    const requestData = await getRequestData();
    const filter = await filterService.createFilter(requestData, { geometries: [worldPolygon], parameters: {} });

    // The rollup has not been refreshed: an empty result proves the request was
    // answered from feature_dai_stats and not by the live aggregation.
    const beforeRefresh = await filterService.getDai(requestData, worldBbox, resolution, filter.id);
    expect(beforeRefresh.cells).toEqual({});

    await refreshDaiStats(requestData.entityManager);
    const dai = await filterService.getDai(requestData, worldBbox, resolution, filter.id);
    // score = 1 soil property + 0 below-30cm + 1 dated layer + 1 distinct year
    expect(Object.values(dai.cells)).toEqual([3]);
    expect(dai.min).toBe(3);
    expect(dai.max).toBe(3);
  });

  it('serves filtered requests from the live query path', async () => {
    await addSyntheticData({ ...syntheticDataOptions, id: 7, featureCount: 1, featureCoordinates: [[0.3, 0.3]] });
    const requestData = await getRequestData();
    const filter = await filterService.createFilter(requestData, {
      geometries: [worldPolygon],
      parameters: { soil_properties: ['ph'] },
    });

    // feature_dai_stats is empty; a non-empty result proves the live path ran
    const dai = await filterService.getDai(requestData, worldBbox, resolution, filter.id);
    expect(Object.values(dai.cells)).toEqual([3]);
  });

  it('routes visibility-filtered requests to the live path and applies the criterion', async () => {
    await addSyntheticData({ ...syntheticDataOptions, id: 10, featureCount: 1, featureCoordinates: [[0.1, 0.1]] });
    const priv = await addSyntheticData({
      ...syntheticDataOptions,
      id: 11,
      featureCount: 1,
      featureCoordinates: [[0.8, 0.8]],
      soilPropertyNames: ['prop_b'],
    });
    const requestData = await getRequestData();
    await requestData.entityManager.query(`UPDATE datasets SET visibility = 'private' WHERE id = $1`, [priv.dataset.id]);
    const filter = await filterService.createFilter(requestData, {
      geometries: [worldPolygon],
      parameters: { visibility: 'public' },
    });

    // feature_dai_stats is empty; a non-empty result proves the live path ran.
    // Only the public feature may contribute: a single cell scoring 3 — if the
    // private one leaked in, there would be a second cell (or a 6 in a merged one).
    const dai = await filterService.getDai(requestData, worldBbox, resolution, filter.id);
    expect(Object.values(dai.cells)).toEqual([3]);
  });
});
