import { describe, it, expect } from '@jest/globals';
import request from 'supertest';
import { StatusCodes } from 'http-status-codes';
import { app } from '../../src/app';
import { FilterCriteria } from '../../src/interfaces/DatasetFilter';
import { getEntityManager } from '../../src/utils/data-source';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import { addDatasetLayer, addLayer, addObservations, addSyntheticData, syntheticDataOptions } from '../../src/utils/mock';

/**
 * A Filter's depth_ranges select the same Layers in every vector consumer: GET /soil-data, coverage, /datasets and
 * /layers (the DAI is in DaiStats.test.ts). Each Layer has its own Soil Property, so the properties a consumer
 * shows are the Layers it matched. The Dataset's soil_depth is 0–10. Under the starting set {0,30,100,200}:
 *   p_0_10 (0–10) → 0–30;  p_20_60 (20–60) → 30–100;  p_0_300 (0–300) → none (spread);  p_no_depth → the Dataset's, 0–30.
 * A Filter's null matches only no recorded depth on the Layer nor its Dataset, so here nothing until soil_depth is cleared.
 */

const AOI = getPolygonFromBbox([0, 0, 1, 1]);
const R = (min_depth: number, max_depth: number | null) => ({ min_depth, max_depth });

const addLayers = async (): Promise<string> => {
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
    const datasetLayer = await addDatasetLayer(synthetic.dataset.id, layer.id, feature.id, propertyId);
    await addObservations([1], synthetic.procedure!.id, datasetLayer.id);
  };
  await add(p2060!.id, 20, 60);
  await add(p0300!.id, 0, 300);
  await add(pNoDepth!.id);
  return synthetic.dataset.slug;
};

const activateSet = async (edges: string): Promise<number> => {
  const entityManager = await getEntityManager();
  await entityManager.query(`UPDATE depth_range_sets SET is_active = false, superseded_at = now() WHERE is_active`);
  const [{ id }] = await entityManager.query(
    `INSERT INTO depth_range_sets (edges, is_active, activated_at) VALUES ($1, true, now()) RETURNING id`,
    [edges],
  );
  return id;
};

const clearDatasetDepth = async () => (await getEntityManager()).query(`UPDATE datasets SET soil_depth = NULL`);

const postFilter = async (parameters: FilterCriteria): Promise<string> => {
  const res = await request(app)
    .post('/data-filters')
    .send({ parameters, geometries: [AOI] });
  expect(res.statusCode).toBe(StatusCodes.CREATED);
  return res.body.id;
};

/** The Soil Properties each consumer shows for the Filter, sorted. */
const matched = async (filterId: string, datasetSlug: string) => {
  const sorted = (slugs: string[]) => [...new Set(slugs)].sort();
  const soilData = await request(app).get(`/soil-data?filterId=${filterId}&datasets=${datasetSlug}&limit=100`).expect(StatusCodes.OK);
  const coverage = await request(app).get(`/data-filters/${filterId}/coverage`).expect(StatusCodes.OK);
  const datasets = await request(app).get(`/data-filters/${filterId}/datasets`).expect(StatusCodes.OK);
  const layers = await request(app).get(`/data-filters/${filterId}/layers`).expect(StatusCodes.OK);
  return {
    soilData: sorted(soilData.body.map((row: { soil_property: string }) => row.soil_property)),
    coverage: sorted(coverage.body.datasets.flatMap((ds: { soil_properties?: string[] }) => ds.soil_properties ?? [])),
    // /datasets lists Datasets only: the one Dataset, or none
    datasets: datasets.body.map((ds: { id: string }) => ds.id),
    layers: sorted(layers.body.map((layer: { soil_property: string }) => layer.soil_property)),
  };
};

const expectEverywhere = (result: Awaited<ReturnType<typeof matched>>, properties: string[], datasetSlug: string) => {
  expect(result).toEqual({
    soilData: properties,
    coverage: properties,
    datasets: properties.length > 0 ? [datasetSlug] : [],
    layers: properties,
  });
};

describe('depth_ranges in the vector consumers', () => {
  it.each([
    ['0–30, a Layer with no depth taking its Dataset range', [R(0, 30)], ['p_0_10', 'p_no_depth']],
    ['30–100', [R(30, 100)], ['p_20_60']],
    ['null: nothing, as every Layer or its Dataset has a depth; the spread 0–300 matches no range', [null], []],
    ['100–200', [R(100, 200)], []],
    ['0–30 and null', [R(0, 30), null], ['p_0_10', 'p_no_depth']],
  ])('match %s', async (_, depthRanges, properties) => {
    const datasetSlug = await addLayers();
    const filterId = await postFilter({ depth_ranges: depthRanges });
    expectEverywhere(await matched(filterId, datasetSlug), properties, datasetSlug);
  });

  it('match null for a Layer with no depth in a Dataset with none', async () => {
    const datasetSlug = await addLayers();
    await clearDatasetDepth();
    const filterId = await postFilter({ depth_ranges: [null] });
    expectEverywhere(await matched(filterId, datasetSlug), ['p_no_depth'], datasetSlug);
  });

  it("keep a Filter's ranges after another set becomes active, and match a range of the new set", async () => {
    const datasetSlug = await addLayers();
    const onStartingSet = await postFilter({ depth_ranges: [R(30, 100)] });
    await activateSet('{0,50}');

    expectEverywhere(await matched(onStartingSet, datasetSlug), ['p_20_60'], datasetSlug);
    // 0–10, 20–60 and the no-depth Layer (0–10) hold more than half in 0–50; 0–300 doesn't
    const onNewSet = await postFilter({ depth_ranges: [R(0, 50)] });
    expectEverywhere(await matched(onNewSet, datasetSlug), ['p_0_10', 'p_20_60', 'p_no_depth'], datasetSlug);
  });

  describe('labels, always under the active set', () => {
    const layerRanges = async (filterId: string) => {
      const layers = await request(app).get(`/data-filters/${filterId}/layers`).expect(StatusCodes.OK);
      return Object.fromEntries(
        layers.body.map((layer: { soil_property: string; depth_ranges: unknown }) => [layer.soil_property, layer.depth_ranges]),
      );
    };

    it('give each Dataset and Filter Layer the effective ranges, leaving out a spread Layer, and coverage the set', async () => {
      await addLayers();
      const filterId = await postFilter({});

      const coverage = await request(app).get(`/data-filters/${filterId}/coverage`).expect(StatusCodes.OK);
      expect(coverage.body.datasets[0].depth_ranges).toEqual([R(0, 30), R(30, 100)]);
      expect(coverage.body.depth_range_set).toEqual({ id: 1, edges: [0, 30, 100, 200] });
      expect(await layerRanges(filterId)).toEqual({
        p_0_10: [R(0, 30)],
        p_20_60: [R(30, 100)],
        p_0_300: [],
        p_no_depth: [R(0, 30)],
      });
    });

    it('list null first for a Layer with no recorded depth on it nor its Dataset', async () => {
      await addLayers();
      await clearDatasetDepth();
      const filterId = await postFilter({});
      const coverage = await request(app).get(`/data-filters/${filterId}/coverage`).expect(StatusCodes.OK);
      expect(coverage.body.datasets[0].depth_ranges).toEqual([null, R(0, 30), R(30, 100)]);
      // A Filter Layer lists ranges only
      expect((await layerRanges(filterId))['p_no_depth']).toEqual([]);
    });

    it("follow the active set, whatever set a Filter's ranges come from", async () => {
      await addLayers();
      const filterId = await postFilter({ depth_ranges: [R(0, 30), R(30, 100)] });
      const newSetId = await activateSet('{0,50}');

      const coverage = await request(app).get(`/data-filters/${filterId}/coverage`).expect(StatusCodes.OK);
      expect(coverage.body.depth_range_set).toEqual({ id: newSetId, edges: [0, 50] });
      // The matching Layers 0–10, 20–60 and the no-depth Layer (0–10) all take 0–50
      expect(coverage.body.datasets[0].depth_ranges).toEqual([R(0, 50)]);
      expect(await layerRanges(filterId)).toEqual({
        p_0_10: [R(0, 50)],
        p_20_60: [R(0, 50)],
        p_no_depth: [R(0, 50)],
      });
    });
  });

  it('leave a Filter without depth_ranges as it was', async () => {
    const datasetSlug = await addLayers();
    const filterId = await postFilter({});
    expectEverywhere(await matched(filterId, datasetSlug), ['p_0_10', 'p_0_300', 'p_20_60', 'p_no_depth'], datasetSlug);
  });
});
