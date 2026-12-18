import { randomUUID } from 'crypto';
import { describe, it, expect } from '@jest/globals';
import { getDataSource, getEntityManager } from '../../src/utils/data-source';
import { addFile, addRasterData } from '../../src/utils/mock';
import {
  createReferenceTable,
  dropReferenceTable,
  insertReferenceValues,
  unavailableReferenceSources,
} from '../../src/data-layer/ReferenceTable';
import { IngestionStatus } from '../../src/types/data';
import { getReferenceTableName } from '../../src/utils/utils';

/** A File whose reference table holds one value from `rasterLayerId`. */
const fileWithValueFrom = async (rasterLayerId: string, name: string = 'samples.csv'): Promise<string> => {
  const em = await getEntityManager();
  const file = await addFile(name);
  await createReferenceTable(em, file.id);
  await insertReferenceValues(em, file.id, 'BulDfine', [{ recordId: 1, value: 1.3, rasterLayerId }]);
  return file.id;
};

const addReferenceLayer = () =>
  addRasterData(undefined, { dataset: 'reference-map', dataset_status: IngestionStatus.PUBLISHED, visibility: 'public' });

describe('reference table', () => {
  it('is created empty again on every run, and dropped', async () => {
    const em = await getEntityManager();
    const dataSource = await getDataSource();
    const fileId = await fileWithValueFrom(randomUUID());
    const table = `${process.env.POSTGRES_SCHEMA}.${getReferenceTableName(fileId)}`;
    expect(await dataSource.query(`SELECT * FROM ${table}`)).toHaveLength(1);

    await createReferenceTable(em, fileId);
    expect(await dataSource.query(`SELECT * FROM ${table}`)).toHaveLength(0);

    await dropReferenceTable(em, fileId);
    const [{ exists }] = await dataSource.query(`SELECT to_regclass($1) IS NOT NULL AS exists`, [table]);
    expect(exists).toBe(false);
  });
});

describe('unavailableReferenceSources', () => {
  it('finds nothing while the map is published and public, or when the File has no reference table', async () => {
    const layer = await addReferenceLayer();
    const em = await getEntityManager();
    expect(await unavailableReferenceSources(em, await fileWithValueFrom(layer.id))).toEqual([]);
    expect(await unavailableReferenceSources(em, (await addFile('unstaged.csv')).id)).toEqual([]);
  });

  it.each([
    ['unpublished', `UPDATE datasets SET status = '${IngestionStatus.LOADED}' WHERE id = $1`],
    ['made private', `UPDATE datasets SET visibility = 'private' WHERE id = $1`],
    ['deleted', `UPDATE datasets SET deleted_at = now() WHERE id = $1`],
  ])('names a map whose Dataset was %s after staging', async (_, sql) => {
    const layer = await addReferenceLayer();
    const fileId = await fileWithValueFrom(layer.id);
    const dataSource = await getDataSource();
    await dataSource.query(sql, [layer.dataset_id]);

    expect(await unavailableReferenceSources(await getEntityManager(), fileId)).toEqual([
      { rasterLayerId: layer.id, datasetName: layer.dataset.name },
    ]);
  });

  it('finds a deleted Raster Layer, and one that no longer exists', async () => {
    const layer = await addReferenceLayer();
    const em = await getEntityManager();
    const dataSource = await getDataSource();
    const fileId = await fileWithValueFrom(layer.id);
    await dataSource.query(`UPDATE raster_layers SET deleted_at = now() WHERE id = $1`, [layer.id]);
    expect(await unavailableReferenceSources(em, fileId)).toEqual([{ rasterLayerId: layer.id, datasetName: layer.dataset.name }]);

    const gone = randomUUID();
    expect(await unavailableReferenceSources(em, await fileWithValueFrom(gone, 'samples_2.csv'))).toEqual([
      { rasterLayerId: gone, datasetName: null },
    ]);
  });
});
