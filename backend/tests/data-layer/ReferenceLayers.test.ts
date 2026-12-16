import { describe, it, expect } from '@jest/globals';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { addFile, addRasterData } from '../../src/utils/mock';
import { getRawTableName } from '../../src/utils/utils';
import { findReferenceCandidates } from '../../src/data-layer/ReferenceLayers';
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
  });

  it('gives a layer with no depth no Standard Depth Range', async () => {
    const layer = await addReferenceLayer({ layerFields: { min_depth: null, max_depth: null } });
    const fileId = await addVectorFile(layer.id, 'inside');
    expect((await find(fileId))[0]!.depthRange).toBeNull();
  });

  it.each([
    ['a private Dataset', { visibility: 'private' as const }],
    ['an unpublished Dataset', { dataset_status: IngestionStatus.LOADED }],
  ])('leaves out a layer of %s', async (_, overrides) => {
    const layer = await addReferenceLayer(overrides);
    const fileId = await addVectorFile(layer.id, 'inside');
    expect(await find(fileId)).toEqual([]);
  });

  it('leaves out a layer of a deleted Dataset, a deleted layer, and a layer with no no-data value', async () => {
    const layer = await addReferenceLayer();
    const fileId = await addVectorFile(layer.id, 'inside');
    const dataSource = await getDataSource();
    const schema = process.env.POSTGRES_SCHEMA;

    await dataSource.query(`UPDATE ${schema}.raster_layers SET nodata_value = NULL WHERE id = $1`, [layer.id]);
    expect(await find(fileId)).toEqual([]);
    await dataSource.query(`UPDATE ${schema}.raster_layers SET nodata_value = $2 WHERE id = $1`, [layer.id, layer.nodata_value ?? 0]);

    await dataSource.query(`UPDATE ${schema}.raster_layers SET deleted_at = now() WHERE id = $1`, [layer.id]);
    expect(await find(fileId)).toEqual([]);
    await dataSource.query(`UPDATE ${schema}.raster_layers SET deleted_at = NULL WHERE id = $1`, [layer.id]);

    await dataSource.query(`UPDATE ${schema}.datasets SET deleted_at = now() WHERE id = $1`, [layer.dataset_id]);
    expect(await find(fileId)).toEqual([]);
  });

  it('leaves out a layer whose footprint does not meet the File, and one of a property not needed', async () => {
    const layer = await addReferenceLayer();
    expect(await find(await addVectorFile(layer.id, 'outside'))).toEqual([]);
    expect(await find(await addVectorFile(layer.id, 'inside', 'samples_2.csv'), ['BulDfine'])).toEqual([]);
  });

  it('gives no candidate when no property is needed, or the File has no geometry', async () => {
    const layer = await addReferenceLayer();
    const fileId = await addVectorFile(layer.id, 'inside');
    expect(await find(fileId, [])).toEqual([]);

    const dataSource = await getDataSource();
    await dataSource.query(`UPDATE ${process.env.POSTGRES_SCHEMA}.${getRawTableName(fileId)} SET geometry = NULL`);
    expect(await find(fileId)).toEqual([]);
  });
});
