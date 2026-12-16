import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import request from 'supertest';
import { app } from '../../src/app';
import {
  findVectorTileLayer,
  renderRasterTile,
  renderVectorTile,
  vectorLayerMatches,
  VectorTileLayer,
} from '../../src/data-layer/FilterLayerTiles';
import { TileAddress, tileLonLatBounds } from '../../src/data-layer/MapTiles';
import { DataFilter } from '../../src/interfaces/DatasetFilter';
import FilterService from '../../src/services/FilterService';
import SoilDataStorage from '../../src/data-layer/SoilDataStorage';
import { GISDataType, IngestionStatus } from '../../src/types/data';
import { vectorLayerId } from '../../src/utils/filterLayers';
import { getPolygonFromBbox } from '../../src/utils/geometry';
import { getEntityManager } from '../../src/utils/data-source';
import {
  addCategory,
  addDataset,
  addDatasetLayer,
  addFeatures,
  addLayer,
  addLicense,
  addObservations,
  addProcedure,
  addSoilProperty,
} from '../../src/utils/mock';
import { decodeLayer } from '../mvt';
import { addRasterFilterData, addRasterFilterMappings } from '../helper';
import * as RasterUtilsModule from '../../src/utils/raster';

const DETAIL_ZOOM = 10;
// Around every Feature these tests add
const AOI = {
  type: 'Polygon',
  coordinates: [
    [
      [10, 45],
      [11, 45],
      [11, 46],
      [10, 46],
      [10, 45],
    ],
  ],
};

/** The tile holding a point at a zoom. */
const tileOf = ([lon, lat]: [number, number], z: number): TileAddress => {
  const tiles = 2 ** z;
  const latitude = (lat * Math.PI) / 180;
  return {
    z,
    x: Math.floor(((lon + 180) / 360) * tiles),
    y: Math.floor(((1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2) * tiles),
  };
};

/** A polygon over the whole tile and around it. */
const AOI_OVER = (tile: TileAddress) => {
  const [west, south, east, north] = tileLonLatBounds(tile);
  return {
    type: 'Polygon',
    coordinates: [
      [
        [west - 1, south - 1],
        [east + 1, south - 1],
        [east + 1, north + 1],
        [west - 1, north + 1],
        [west - 1, south - 1],
      ],
    ],
  };
};

const postFilter = async (parameters: object = {}, geometries: object[] = [AOI]): Promise<DataFilter> => {
  const { body } = await request(app).post('/data-filters').send({ parameters, geometries });
  return new FilterService().getFilterById({ entityManager: await getEntityManager(), entitlements: {} } as never, body.id);
};

describe('renderVectorTile', () => {
  let datasetId: string;
  let soilPropertyId: string;
  let procedureId: string;
  let licenseIds: [string, string];
  let layer: VectorTileLayer;

  beforeEach(async () => {
    layers.clear();
    const [first, second] = [await addLicense('tile license a'), await addLicense('tile license b')];
    licenseIds = [first.id, second.id];
    const dataset = await addDataset('tile dataset', [10, 45, 11, 46], GISDataType.POINT, [first.slug]);
    dataset.soil_depth = { min: 0, max: 100 };
    await dataset.save();
    datasetId = dataset.id;
    const soilProperty = await addSoilProperty('tile ph', (await addCategory('tile category')).id);
    soilPropertyId = soilProperty.id;
    const procedure = await addProcedure('tile procedure');
    procedureId = procedure.id;
    layer = (await findVectorTileLayer(await getEntityManager(), `${dataset.slug}:${soilProperty.slug}:${procedure.slug}`))!;
  });

  // Layers are unique by licence, date and depths, so Features share them
  const layers = new Map<string, Promise<{ id: string }>>();
  const layerOf = (license: string | undefined, date: string, [minDepth, maxDepth]: [number, number]) => {
    const key = [license, date, minDepth, maxDepth].join('|');
    if (!layers.has(key)) layers.set(key, addLayer(license, date, minDepth, maxDepth));
    return layers.get(key)!;
  };

  /** A Feature at `point`, with one Layer per entry holding its Observations of the tile Soil Property. */
  const addFeature = async (
    point: [number, number],
    layers: { values: number[]; procedure?: string | null; depth?: [number, number]; date?: string; license?: string | null }[],
  ): Promise<string> => {
    const [feature] = await addFeatures(GISDataType.POINT, [point]);
    for (const { values, procedure, depth = [0, 10], date = '2020-05-01', license = licenseIds[0] } of layers) {
      const soilLayer = await layerOf(license ?? undefined, date, depth);
      const datasetLayer = await addDatasetLayer(datasetId, soilLayer.id, feature.id, soilPropertyId);
      await addObservations(values, procedure === undefined ? procedureId : (procedure as string), datasetLayer.id);
    }
    return feature.id;
  };

  const render = async (filter: DataFilter, tile: TileAddress, tileLayer: VectorTileLayer = layer) => {
    const mvt = await renderVectorTile(await getEntityManager(), filter, tileLayer, tile, DETAIL_ZOOM);
    return mvt ? decodeLayer(mvt, 'values') : null;
  };

  it('draws each Feature with the mean of its Observations, its year and its id', async () => {
    const first = await addFeature([10.5, 45.5], [{ values: [5] }]);
    const second = await addFeature([10.501, 45.501], [{ values: [7] }]);

    const features = await render(await postFilter(), tileOf([10.5, 45.5], 12));

    expect(features).toHaveLength(2);
    const byFeature = new Map(features!.map(feature => [feature.properties['feature_id'], feature]));
    expect(byFeature.get(first)!.properties).toMatchObject({ value: 5, count: 1, min: 5, max: 5, year: 2020 });
    expect(byFeature.get(second)!.properties).toMatchObject({ value: 7, count: 1, year: 2020 });
    expect(byFeature.get(first)!.type).toBe('Point');
    expect(byFeature.get(first)!.id).not.toBe(byFeature.get(second)!.id);
    expect(byFeature.get(first)!.id).toBeLessThan(2 ** 53);
  });

  it("averages a Feature's depths, and gives their range and licences", async () => {
    await addFeature(
      [10.5, 45.5],
      [
        { values: [6.8], depth: [0, 5], license: licenseIds[0] },
        { values: [6.3], depth: [5, 15], license: licenseIds[1] },
      ],
    );

    const [feature] = (await render(await postFilter(), tileOf([10.5, 45.5], 12)))!;

    expect(feature!.properties['value']).toBeCloseTo(6.55, 5);
    expect(feature!.properties).toMatchObject({ count: 2, min_depth: 0, max_depth: 15, licenses: 'tile-license-a,tile-license-b' });
  });

  it("takes the Dataset's depth and licences for a Layer without them, and has no year when undated", async () => {
    const [feature] = await addFeatures(GISDataType.POINT, [[10.5, 45.5]]);
    const undated = await addLayer(undefined, undefined, undefined, undefined);
    await addObservations([4], procedureId, (await addDatasetLayer(datasetId, undated.id, feature.id, soilPropertyId)).id);

    const [drawn] = (await render(await postFilter(), tileOf([10.5, 45.5], 12)))!;

    expect(drawn!.properties).toMatchObject({ value: 4, min_depth: 0, max_depth: 100, licenses: 'tile-license-a' });
    expect(drawn!.properties).not.toHaveProperty('year');
  });

  it('draws one feature per year of a Feature', async () => {
    await addFeature(
      [10.5, 45.5],
      [
        { values: [1], date: '2019-03-01' },
        { values: [3], date: '2021-03-01' },
      ],
    );

    const features = (await render(await postFilter(), tileOf([10.5, 45.5], 12)))!;

    expect(features.map(feature => [feature.properties['year'], feature.properties['value']]).sort()).toEqual([
      [2019, 1],
      [2021, 3],
    ]);
    expect(features[0]!.id).not.toBe(features[1]!.id);
  });

  it("averages only the layer's procedure, and a two-part id only the Observations with none", async () => {
    const other = await addProcedure('other tile procedure');
    await addFeature(
      [10.5, 45.5],
      [
        { values: [2], depth: [0, 10] },
        { values: [10], depth: [10, 20], procedure: other.id },
        { values: [20, 30], depth: [20, 30], procedure: null },
      ],
    );
    const filter = await postFilter();
    const tile = tileOf([10.5, 45.5], 12);

    const [withProcedure] = (await render(filter, tile))!;
    const [withNone] = (await render(filter, tile, { ...layer, procedureId: null }))!;

    expect(withProcedure!.properties).toMatchObject({ value: 2, count: 1 });
    expect(withNone!.properties).toMatchObject({ value: 25, count: 2, min_depth: 20, max_depth: 30 });
  });

  it("averages only the Observations the filter's criteria keep", async () => {
    await addFeature(
      [10.5, 45.5],
      [
        { values: [2], depth: [0, 10] },
        { values: [8], depth: [40, 50] },
      ],
    );

    const [feature] = (await render(await postFilter({ max_depth: 30 }), tileOf([10.5, 45.5], 12)))!;

    expect(feature!.properties).toMatchObject({ value: 2, count: 1, max_depth: 10 });
  });

  it("leaves out Features outside the filter's geometries, and is null when none is left", async () => {
    await addFeature([10.5, 45.5], [{ values: [5] }]);
    const elsewhere = {
      type: 'Polygon',
      coordinates: [
        [
          [10.6, 45.6],
          [10.7, 45.6],
          [10.7, 45.7],
          [10.6, 45.7],
          [10.6, 45.6],
        ],
      ],
    };

    expect(await render(await postFilter({}, [elsewhere]), tileOf([10.5, 45.5], 12))).toBeNull();
  });

  it('summarises the Features of one cell and year below the detail zoom, with a stable id', async () => {
    await addFeature([10.5, 45.5], [{ values: [5] }]);
    await addFeature([10.501, 45.501], [{ values: [7] }]);
    const filter = await postFilter();
    const tile = tileOf([10.5, 45.5], 4);

    const cells = (await render(filter, tile))!;
    const again = (await render(filter, tile))!;

    expect(cells).toHaveLength(1);
    expect(cells[0]!.properties).toMatchObject({ value: 6, count: 2, min: 5, max: 7, year: 2020, min_depth: 0, max_depth: 10 });
    expect(cells[0]!.properties).not.toHaveProperty('feature_id');
    expect(cells[0]!.id).toBe(again[0]!.id);
  });

  it("puts a polygon in the cell of its point below the detail zoom, when it meets the filter's geometries only in another tile", async () => {
    // Its point is west of 0°, where the filter has no geometry
    const [polygon] = await addFeatures(GISDataType.POLYGONAL, [
      [
        [
          [-3, 10],
          [0.5, 10],
          [0.5, 11],
          [-3, 11],
          [-3, 10],
        ],
      ],
    ]);
    const soilLayer = await layerOf(licenseIds[0], '2020-05-01', [0, 10]);
    const datasetLayer = await addDatasetLayer(datasetId, soilLayer.id, polygon.id, soilPropertyId);
    await addObservations([5], procedureId, datasetLayer.id);
    const filter = await postFilter({}, [getPolygonFromBbox([0.1, 9, 1, 12])]);

    const west = await render(filter, { z: 1, x: 0, y: 0 });

    expect(west).toHaveLength(1);
    expect(west![0]!.properties).toMatchObject({ value: 5, count: 1 });
    expect(await render(filter, { z: 1, x: 1, y: 0 })).toBeNull();
  });

  it("draws a polygon whole in each raw tile it crosses, when it meets the filter's geometries only in one", async () => {
    // At z=10 a tile edge is at lon 10.547; the filter is deep in the west tile, past the render buffer
    const [polygon] = await addFeatures(GISDataType.POLYGONAL, [getPolygonFromBbox([10.3, 45.4, 10.7, 45.6]).coordinates]);
    const soilLayer = await layerOf(licenseIds[0], '2020-05-01', [0, 10]);
    const datasetLayer = await addDatasetLayer(datasetId, soilLayer.id, polygon.id, soilPropertyId);
    await addObservations([5], procedureId, datasetLayer.id);
    const filter = await postFilter({}, [getPolygonFromBbox([10.3, 45.3, 10.4, 45.7])]);
    const west = tileOf([10.35, 45.5], DETAIL_ZOOM);

    const drawn = [await render(filter, west), await render(filter, { ...west, x: west.x + 1 })];

    expect(drawn.map(features => features?.map(feature => feature.properties['feature_id']))).toEqual([[polygon.id], [polygon.id]]);
  });

  describe('with raster filters', () => {
    // The land_cover fixture is 200 everywhere over lon -82.1..-80, lat -35..-31.9
    const IN_RASTER = getPolygonFromBbox([-80.82, -33.8, -80.76, -33.73]);
    const POINT: [number, number] = [-80.8, -33.75];
    const LAND_COVER = { raster_filters: { land_cover: [200] } };

    beforeEach(async () => {
      await addRasterFilterData();
      await addRasterFilterMappings();
      // The test dump has no overview tables
      jest.spyOn(RasterUtilsModule, 'selectOverviewTable').mockImplementation((table: string) => table);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** A polygonal Feature of the tile layer with one Observation. */
    const addPolygon = async (bbox: [number, number, number, number], value: number) => {
      const [polygon] = await addFeatures(GISDataType.POLYGONAL, [getPolygonFromBbox(bbox).coordinates]);
      const soilLayer = await layerOf(licenseIds[0], '2020-05-01', [0, 10]);
      const datasetLayer = await addDatasetLayer(datasetId, soilLayer.id, polygon.id, soilPropertyId);
      await addObservations([value], procedureId, datasetLayer.id);
    };

    it.each([
      ['a point', () => addFeature(POINT, [{ values: [5] }])],
      ['a polygon', () => addPolygon([-80.81, -33.76, -80.79, -33.74], 5)],
    ])('summarises %s below the detail zoom, and leaves it out when the raster filter does not keep it', async (_, add) => {
      await add();
      const tile = tileOf(POINT, 5);

      const cells = await render(await postFilter(LAND_COVER, [IN_RASTER]), tile);

      expect(cells).toHaveLength(1);
      expect(cells![0]!.properties).toMatchObject({ value: 5, count: 1 });
      expect(await render(await postFilter({ raster_filters: { land_cover: [10] } }, [IN_RASTER]), tile)).toBeNull();
    });

    it("puts a polygon in the cell of its point, when it meets the filter's geometries only in another tile", async () => {
      // At z=9 a tile edge is at lon -80.859: the polygon's point is west of it, the filter east of it.
      // Their overlap (lon -80.82..-80.80) lies only in the land_cover raster tile lon -80.842..-80.588,
      // which does not meet the west tile, so the raster must be clipped by the Features' extent, not the tile.
      await addPolygon([-81.5, -33.8, -80.8, -33.7], 5);
      const filter = await postFilter(LAND_COVER, [getPolygonFromBbox([-80.82, -34, -80.5, -33.5])]);
      const west = tileOf([-81.2, -33.75], 9);
      const east = { ...west, x: west.x + 1 };

      const cells = await render(filter, west);

      expect(cells).toHaveLength(1);
      expect(cells![0]!.properties).toMatchObject({ value: 5, count: 1 });
      expect(await render(filter, east)).toBeNull();
    });

    it("draws a polygon whole in each raw tile it crosses, when it meets the filter's geometries only in one", async () => {
      // At z=10 a tile edge is at lon -80.859; the filter is deep in the west tile, past the render buffer
      await addPolygon([-81.0, -33.8, -80.7, -33.7], 5);
      const filter = await postFilter(LAND_COVER, [getPolygonFromBbox([-81.0, -34, -80.95, -33.5])]);
      const west = tileOf([-80.95, -33.75], DETAIL_ZOOM);

      const drawn = [await render(filter, west), await render(filter, { ...west, x: west.x + 1 })];

      expect(drawn.map(features => features?.map(feature => feature.properties['value']))).toEqual([[5], [5]]);
    });

    it.each([
      [DETAIL_ZOOM, true, true],
      [DETAIL_ZOOM, true, false],
      [DETAIL_ZOOM, false, true],
      [DETAIL_ZOOM, false, false],
      [5, true, true],
      [5, true, false],
      [5, false, true],
      [5, false, false],
    ])('binds only parameters its SQL uses, at z=%i, with geometries %s and raster filters %s', async (z, geometries, rasterFilters) => {
      await addFeature(POINT, [{ values: [5] }]);
      const filter = await postFilter(rasterFilters ? LAND_COVER : {}, geometries ? [IN_RASTER] : []);
      const entityManager = await getEntityManager();
      const query = jest.spyOn(entityManager, 'query');

      const mvt = await renderVectorTile(entityManager, filter, layer, tileOf(POINT, z), DETAIL_ZOOM);

      expect(mvt).not.toBeNull();
      const [sql, params] = query.mock.calls.at(-1)!;
      const unused = (params as unknown[]).map((_, i) => `$${i + 1}`).filter(n => !new RegExp(`\\${n}(?!\\d)`).test(sql));
      expect(unused).toEqual([]);
    });
  });

  describe('vectorLayerMatches', () => {
    const PUBLISHED = [IngestionStatus.PUBLISHED];

    /** Whether the one-layer check matches, asserted equal to whether GET /layers lists the layer. */
    const matches = async (filter: DataFilter, tileLayer: VectorTileLayer = layer, statuses: IngestionStatus[] = PUBLISHED) => {
      const entityManager = await getEntityManager();
      const matched = await vectorLayerMatches(entityManager, filter, tileLayer, statuses);
      const listed = (await new SoilDataStorage().filterVectorLayers(entityManager, filter, undefined, statuses)).some(
        row => vectorLayerId(row.dataset_id, row.soil_property, row.procedure) === tileLayer.id,
      );
      expect(matched).toBe(listed);
      return matched;
    };

    it('matches a layer with an Observation the filter keeps', async () => {
      await addFeature([10.5, 45.5], [{ values: [5] }]);

      expect(await matches(await postFilter())).toBe(true);
    });

    it("does not match a layer whose Observations are all outside the filter's geometries", async () => {
      await addFeature([10.5, 45.5], [{ values: [5] }]);
      const elsewhere = {
        type: 'Polygon',
        coordinates: [
          [
            [10.6, 45.6],
            [10.7, 45.6],
            [10.7, 45.7],
            [10.6, 45.7],
            [10.6, 45.6],
          ],
        ],
      };

      expect(await matches(await postFilter({}, [elsewhere]))).toBe(false);
    });

    it('does not match a layer whose Observations are all outside the depth criterion', async () => {
      await addFeature([10.5, 45.5], [{ values: [8], depth: [40, 50] }]);

      expect(await matches(await postFilter({ max_depth: 30 }))).toBe(false);
      expect(await matches(await postFilter({ max_depth: 45 }))).toBe(true);
    });

    it('matches only the layer of its procedure, and a two-part id only Observations with none', async () => {
      const other = await addProcedure('other match procedure');
      await addFeature([10.5, 45.5], [{ values: [10], procedure: other.id }]);
      const filter = await postFilter();
      const twoPart = { ...layer, id: layer.id.split(':').slice(0, 2).join(':'), procedureId: null };

      expect(await matches(filter)).toBe(false);
      expect(await matches(filter, twoPart)).toBe(false);
      await addFeature([10.5, 45.5], [{ values: [3], procedure: null, depth: [10, 20] }]);
      expect(await matches(filter, twoPart)).toBe(true);
    });

    it("matches a Dataset only at the caller's statuses", async () => {
      await addFeature([10.5, 45.5], [{ values: [5] }]);
      const entityManager = await getEntityManager();
      await entityManager.query(`UPDATE ${process.env.POSTGRES_SCHEMA}.datasets SET status = $1 WHERE id = $2`, [
        IngestionStatus.LOADED,
        datasetId,
      ]);
      const filter = await postFilter();

      expect(await matches(filter)).toBe(false);
      expect(await matches(filter, layer, [IngestionStatus.PUBLISHED, IngestionStatus.LOADED])).toBe(true);
    });
  });
});

describe('renderRasterTile', () => {
  const TILE: TileAddress = { z: 8, x: 136, y: 91 };
  const CELLS = 64;
  // Cell i holds i, so a feature's value names its cell
  const values = Array.from({ length: CELLS * CELLS }, (_, i) => i);

  const render = async (filter: DataFilter, cellValues: (number | null)[]) => {
    const mvt = await renderRasterTile(await getEntityManager(), filter, TILE, cellValues);
    return mvt ? decodeLayer(mvt, 'values') : null;
  };

  it("draws only the cells whose centre is in the filter's geometries, as squares", async () => {
    const [west, south, east, north] = tileLonLatBounds(TILE);
    const middle = (west + east) / 2;
    const westHalf = {
      type: 'Polygon',
      coordinates: [
        [
          [west - 1, south - 1],
          [middle, south - 1],
          [middle, north + 1],
          [west - 1, north + 1],
          [west - 1, south - 1],
        ],
      ],
    };

    const features = (await render(await postFilter({}, [westHalf]), values))!;

    const drawn = features.map(feature => feature.properties['value'] as number).sort((a, b) => a - b);
    expect(drawn).toEqual(values.filter(i => i % CELLS < CELLS / 2));
    expect(features.every(feature => feature.type === 'Polygon' && feature.id === undefined)).toBe(true);
    // Cell 0 is the north-west square: 64 MVT units a side
    const first = features.find(feature => feature.properties['value'] === 0)!;
    expect(new Set(first.vertices.map(([x]) => x))).toEqual(new Set([0, 64]));
    expect(new Set(first.vertices.map(([, y]) => y))).toEqual(new Set([0, 64]));
  });

  it('draws no square for a cell without a value, and is null when none has one', async () => {
    const filter = await postFilter({}, [AOI_OVER(TILE)]);

    const features = (await render(filter, [7, null, ...Array(CELLS * CELLS - 2).fill(null)]))!;

    expect(features.map(feature => feature.properties['value'])).toEqual([7]);
    expect(await render(filter, Array(CELLS * CELLS).fill(null))).toBeNull();
  });
});
