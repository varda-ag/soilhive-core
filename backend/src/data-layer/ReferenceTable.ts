import { EntityManager } from 'typeorm';
import { getReferenceTableName } from '../utils/utils';
import { referenceSourceDatasetSql } from './ReferenceLayers';

/**
 * The per-File reference table (docs/adr/0093): for each row of the File's raw table and each
 * Reference value its conversions need, the value file-to-db sampled from a map, and the Raster
 * Layer it came from. A row no map has a value for is simply absent. The cleaning query reads it;
 * nothing is sampled while a request waits.
 */
const qualified = (fileId: string): string => `"${process.env.POSTGRES_SCHEMA}"."${getReferenceTableName(fileId)}"`;

/** Drops the File's reference table and creates it again, empty. Every file-to-db run starts here. */
export async function createReferenceTable(em: EntityManager, fileId: string): Promise<void> {
  const table = qualified(fileId);
  await em.query(`DROP TABLE IF EXISTS ${table}`);
  await em.query(
    `CREATE TABLE ${table} (
       record_id bigint NOT NULL,
       property text NOT NULL,
       value numeric NOT NULL,
       raster_layer_id uuid NOT NULL,
       PRIMARY KEY (record_id, property)
     )`,
  );
}

/** Drops the File's reference table, wherever its raw table is dropped. */
export async function dropReferenceTable(em: EntityManager, fileId: string): Promise<void> {
  await em.query(`DROP TABLE IF EXISTS ${qualified(fileId)}`);
}

export interface SampledReferenceValue {
  recordId: number;
  value: number;
  rasterLayerId: string;
}

/** Writes the values sampled for one Reference value (`property`, a subproperty code) in one statement. */
export async function insertReferenceValues(
  em: EntityManager,
  fileId: string,
  property: string,
  values: SampledReferenceValue[],
): Promise<void> {
  if (values.length === 0) return;
  await em.query(
    `INSERT INTO ${qualified(fileId)} (record_id, property, value, raster_layer_id)
     SELECT record_id, $1, value, raster_layer_id
     FROM unnest($2::bigint[], $3::float8[], $4::uuid[]) AS v(record_id, value, raster_layer_id)`,
    [property, values.map(v => v.recordId), values.map(v => v.value), values.map(v => v.rasterLayerId)],
  );
}

export interface UnavailableReferenceSource {
  rasterLayerId: string;
  /** The map's Dataset, when the Raster Layer still exists. */
  datasetName: string | null;
}

/**
 * The Raster Layers the File's sampled values came from that may no longer supply Reference values:
 * deleted, or in a Dataset that is deleted, no longer published or no longer public (the rule
 * findReferenceCandidates applies). The Bulk Load refuses to load such values. Empty when the File
 * has no reference table.
 */
export async function unavailableReferenceSources(em: EntityManager, fileId: string): Promise<UnavailableReferenceSource[]> {
  const schema = process.env.POSTGRES_SCHEMA;
  const [{ exists }]: [{ exists: boolean }] = await em.query(`SELECT to_regclass($1) IS NOT NULL AS exists`, [qualified(fileId)]);
  if (!exists) return [];
  const rows: { raster_layer_id: string; dataset_name: string | null }[] = await em.query(
    `SELECT sources.raster_layer_id::text AS raster_layer_id, d.name AS dataset_name
     FROM (SELECT DISTINCT raster_layer_id FROM ${qualified(fileId)}) sources
     LEFT JOIN ${schema}.raster_layers rl ON rl.id = sources.raster_layer_id
     LEFT JOIN ${schema}.datasets d ON d.id = rl.dataset_id
     WHERE rl.id IS NULL OR rl.deleted_at IS NOT NULL OR d.id IS NULL OR NOT (${referenceSourceDatasetSql('d')})
     ORDER BY d.name NULLS LAST, 1`,
  );
  return rows.map(row => ({ rasterLayerId: row.raster_layer_id, datasetName: row.dataset_name }));
}
