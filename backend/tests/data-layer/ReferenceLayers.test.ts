import { describe, it, expect } from '@jest/globals';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { addFile, addRasterData } from '../../src/utils/mock';
import { getRawTableName } from '../../src/utils/utils';
import { findRasterReferenceCandidates, findReferenceCandidates, referenceOverlapRatios } from '../../src/data-layer/ReferenceLayers';
import type { Envelope } from '../../src/utils/GdalCLI';
import { IngestionStatus } from '../../src/types/data';
import RasterLayerEntity from '../../src/entities/RasterLayer';

// addRasterData's default Soil Property: its acronym is its name
const CODE = 'Organic Carbon Stock';

/** A published, public Raster Layer of CODE, 0–30 cm, from the default fixture. */
const addReferenceLayer = (overrides: Parameters<typeof addRasterData>[1] = {}): Promise<RasterLayerEntity> =>
  addRasterData(undefined, {
    dataset: 'reference-map',
    dataset_status: IngestionStatus.PUBLISHED,
    visibility: 'public',
    layerFields: { min_depth: 0, max_depth: 30 },
    ...overrides,
  });

/**
 * A vector File whose raw table holds one point: on the layer's footprint, or just outside its
 * bounding box. Returns the File's id.
 */
const addVectorFile = async (layerId: string, where: 'inside' | 'outside', name: string = 'samples.csv'): Promise<string> => {
  const dataSource = await getDataSource();
  const schema = process.env.POSTGRES_SCHEMA;
  const file = await addFile(name);
  const table = `${schema}.${getRawTableName(file.id)}`;
  await dataSource.query(`CREATE TABLE ${table} (record_id int PRIMARY KEY, geometry geometry(Point, 4326))`);
  const point =
    where === 'inside'
      ? `(SELECT ST_PointOnSurface(fp.geom)
          FROM ${schema}.raster_layer_footprints rlf
          INNER JOIN ${schema}.raster_footprints fp ON fp.id = rlf.raster_footprint_id
          WHERE rlf.raster_layer_id = $1 LIMIT 1)`
      : `(SELECT ST_SetSRID(ST_MakePoint(
            CASE WHEN ST_XMax(bbox) < 179 THEN ST_XMax(bbox) + 0.5 ELSE ST_XMin(bbox) - 0.5 END,
            (ST_YMin(bbox) + ST_YMax(bbox)) / 2), 4326)
          FROM ${schema}.raster_layers WHERE id = $1)`;
  await dataSource.query(`INSERT INTO ${table} (record_id, geometry) VALUES (1, ${point})`, [layerId]);
  return file.id;
};

const find = async (fileId: string, codes: string[] = [CODE]) => findReferenceCandidates(await getEntityManager(), fileId, codes);

const update = async (table: 'raster_layers' | 'datasets', set: string, id: string, ...params: unknown[]): Promise<void> => {
  const dataSource = await getDataSource();
  await dataSource.query(`UPDATE ${process.env.POSTGRES_SCHEMA}.${table} SET ${set} WHERE id = $1`, [id, ...params]);
};

// Ingesting a raster runs GDAL, the slow part of these tests: each test ingests one layer and
// covers its cases by updating the layer's rows, which the query reads as they are at query time.
describe('findReferenceCandidates', () => {
  it('finds a published, public layer of a needed property whose footprint meets the File', async () => {
    const layer = await addReferenceLayer();
    const fileId = await addVectorFile(layer.id, 'inside');

    const [candidate, ...rest] = await find(fileId);

    expect(rest).toHaveLength(0);
    expect(candidate).toMatchObject({
      rasterLayerId: layer.id,
      datasetSlug: layer.dataset.slug,
      soilPropertyCode: CODE,
      filePath: layer.file.file_path,
      band: layer.band,
      nodata: Number(layer.nodata_value),
      resolutionM: layer.resolution_m,
      minDepth: 0,
      maxDepth: 30,
      // midpoint 15 is on a boundary: the deeper range
      depthRange: 15,
    });

    // A layer with no depth has no Standard Depth Range
    await update('raster_layers', 'min_depth = NULL, max_depth = NULL', layer.id);
    expect((await find(fileId))[0]!.depthRange).toBeNull();
  });

  it('leaves out a layer of a private, unpublished or deleted Dataset, a deleted layer, and a layer with no no-data value', async () => {
    const layer = await addReferenceLayer();
    const fileId = await addVectorFile(layer.id, 'inside');
    // Found as it is, so each case below is left out for its own change alone
    expect(await find(fileId)).toHaveLength(1);

    await update('datasets', 'visibility = $2', layer.dataset_id, 'private');
    expect(await find(fileId)).toEqual([]);
    await update('datasets', 'visibility = $2', layer.dataset_id, 'public');

    await update('datasets', 'status = $2', layer.dataset_id, IngestionStatus.LOADED);
    expect(await find(fileId)).toEqual([]);
    await update('datasets', 'status = $2', layer.dataset_id, IngestionStatus.PUBLISHED);

    await update('raster_layers', 'nodata_value = NULL', layer.id);
    expect(await find(fileId)).toEqual([]);
    await update('raster_layers', 'nodata_value = $2', layer.id, layer.nodata_value ?? 0);

    await update('raster_layers', 'deleted_at = now()', layer.id);
    expect(await find(fileId)).toEqual([]);
    await update('raster_layers', 'deleted_at = NULL', layer.id);

    await update('datasets', 'deleted_at = now()', layer.dataset_id);
    expect(await find(fileId)).toEqual([]);
  });

  it('gives no candidate when the File does not meet the layer or has no geometry, or no needed property has one', async () => {
    const layer = await addReferenceLayer();
    expect(await find(await addVectorFile(layer.id, 'outside'))).toEqual([]);

    const fileId = await addVectorFile(layer.id, 'inside', 'samples_2.csv');
    expect(await find(fileId, ['BulDfine'])).toEqual([]);
    expect(await find(fileId, [])).toEqual([]);
    // Found as it is, so it is left out below for having no geometry alone
    expect(await find(fileId)).toHaveLength(1);

    const dataSource = await getDataSource();
    await dataSource.query(`UPDATE ${process.env.POSTGRES_SCHEMA}.${getRawTableName(fileId)} SET geometry = NULL`);
    expect(await find(fileId)).toEqual([]);
  });
});

describe('findRasterReferenceCandidates', () => {
  /** The layer's bounding box, grown or moved: [west, south, east, north]. */
  const bboxOf = async (layerId: string): Promise<Envelope> => {
    const dataSource = await getDataSource();
    const [row] = await dataSource.query(
      `SELECT ST_XMin(bbox) AS w, ST_YMin(bbox) AS s, ST_XMax(bbox) AS e, ST_YMax(bbox) AS n FROM ${process.env.POSTGRES_SCHEMA}.raster_layers WHERE id = $1`,
      [layerId],
    );
    return [Number(row.w), Number(row.s), Number(row.e), Number(row.n)];
  };

  const findIn = async (envelope: Envelope, codes: string[] = [CODE]) =>
    findRasterReferenceCandidates(await getEntityManager(), envelope, codes);

  it("finds a layer over the Band's extent, with its Dataset's name", async () => {
    const layer = await addReferenceLayer();
    const [west, south, east, north] = await bboxOf(layer.id);

    const [found, ...rest] = await findIn([west - 1, south - 1, east + 1, north + 1]);
    expect(rest).toHaveLength(0);
    expect(found).toMatchObject({ rasterLayerId: layer.id, datasetName: layer.dataset.name, depthRange: 15 });
  });

  it('finds nothing away from the layer, for a property no layer measures, or when the layer has no no-data value', async () => {
    const layer = await addReferenceLayer();
    const [west, south, east, north] = await bboxOf(layer.id);
    const width = east - west;

    expect(await findIn([east + width, south, east + 2 * width, north])).toEqual([]);
    expect(await findIn([west, south, east, north], ['BulDfine'])).toEqual([]);
    await update('raster_layers', 'nodata_value = NULL', layer.id);
    expect(await findIn([west, south, east, north])).toEqual([]);
  });

  it('reads an extent that crosses the antimeridian (west > east) as the two sides of it', async () => {
    const layer = await addReferenceLayer();
    const [west, south, east, north] = await bboxOf(layer.id);

    // From just west of the layer east across ±180° to 179.5°W: holds the layer
    expect((await findIn([west - 0.5, south, -179.5, north])).map(c => c.rasterLayerId)).toEqual([layer.id]);
    // From just east of the layer round to just west of it: everything but the layer
    expect(await findIn([east + 0.5, south, west - 0.5, north])).toEqual([]);
  });
});

describe('referenceOverlapRatios', () => {
  const bboxOf = async (layerId: string): Promise<Envelope> => {
    const dataSource = await getDataSource();
    const [row] = await dataSource.query(
      `SELECT ST_XMin(bbox) AS w, ST_YMin(bbox) AS s, ST_XMax(bbox) AS e, ST_YMax(bbox) AS n FROM ${process.env.POSTGRES_SCHEMA}.raster_layers WHERE id = $1`,
      [layerId],
    );
    return [Number(row.w), Number(row.s), Number(row.e), Number(row.n)];
  };

  const ratiosIn = async (envelope: Envelope, ids: string[]) => referenceOverlapRatios(await getEntityManager(), envelope, ids);

  /** The same share worked out the plain way, cutting every piece, to check the shortcuts against. */
  const plainRatio = async (layerId: string, [west, south, east, north]: Envelope): Promise<number> => {
    const dataSource = await getDataSource();
    const schema = process.env.POSTGRES_SCHEMA;
    const [row] = await dataSource.query(
      `SELECT SUM(ST_Area(ST_Intersection(fp.geom, ST_MakeEnvelope($2, $3, $4, $5, 4326))::geography, false))
                / SUM(ST_Area(fp.geom::geography, false)) AS ratio
       FROM ${schema}.raster_layer_footprints rlf
       INNER JOIN ${schema}.raster_footprints fp ON fp.id = rlf.raster_footprint_id
       WHERE rlf.raster_layer_id = $1`,
      [layerId, west, south, east, north],
    );
    return Number(row.ratio);
  };

  it("gives the share of the layer's footprint within the extent, as cutting every piece would", async () => {
    const layer = await addReferenceLayer();
    const [west, south, east, north] = await bboxOf(layer.id);

    const whole = await ratiosIn([west - 1, south - 1, east + 1, north + 1], [layer.id]);
    expect(whole.get(layer.id)).toBeCloseTo(1, 6);

    // Half the bounding box: pieces inside, outside and across the edge
    const half: Envelope = [west, south, (west + east) / 2, north];
    const ratio = (await ratiosIn(half, [layer.id])).get(layer.id)!;
    expect(ratio).toBeGreaterThan(0);
    expect(ratio).toBeLessThan(1);
    expect(ratio).toBeCloseTo(await plainRatio(layer.id, half), 6);
  });

  it('gives 0 away from the layer, and leaves out a layer it was not asked for or that has no footprint', async () => {
    const layer = await addReferenceLayer();
    const [west, south, east, north] = await bboxOf(layer.id);
    const width = east - west;

    expect((await ratiosIn([east + width, south, east + 2 * width, north], [layer.id])).get(layer.id)).toBe(0);
    expect(await ratiosIn([west, south, east, north], [])).toEqual(new Map());
    expect((await ratiosIn([west, south, east, north], ['00000000-0000-0000-0000-000000000000'])).size).toBe(0);
  });

  it('reads an extent that crosses the antimeridian as the two sides of it', async () => {
    const layer = await addReferenceLayer();
    const [west, south, , north] = await bboxOf(layer.id);
    expect((await ratiosIn([west - 0.5, south - 0.5, -179.5, north + 0.5], [layer.id])).get(layer.id)).toBeCloseTo(1, 6);
  });
});
