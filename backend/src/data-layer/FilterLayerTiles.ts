import { EntityManager } from 'typeorm';
import { EntityType } from '../types/data';
import { parseVectorLayerId, vectorLayerId } from '../utils/filterLayers';

/** A vector Filter Layer as its tiles read it: one Dataset, Soil Property and procedure (ADR 0091). */
export interface VectorTileLayer {
  kind: 'vector';
  /** The layer's id with current slugs. */
  id: string;
  datasetId: string;
  datasetSlug: string;
  soilPropertyId: string;
  /** Null for the Observations that have no procedure. */
  procedureId: string | null;
}

/** A Raster Layer as its tiles read it. */
export interface RasterTileLayer {
  kind: 'raster';
  id: string;
  datasetSlug: string;
}

export type TileLayer = VectorTileLayer | RasterTileLayer;

/** Rows of `alias` named by the slug in `param`: its current slug or an old one (docs/adr/0071). */
const namedBySlug = (alias: string, entityType: EntityType, param: string): string =>
  `${alias}.deleted_at IS NULL
   AND (${alias}.slug = ${param}
     OR ${alias}.id IN (SELECT entity_id FROM ${process.env.POSTGRES_SCHEMA}.slug_history WHERE entity_type = '${entityType}' AND slug = ${param}))`;

/**
 * The vector Filter Layer a layer id names, its slugs resolved through slug history, or null when
 * the id is malformed or one of its slugs names nothing. Whether a filter lists it is not checked.
 */
export async function findVectorTileLayer(entityManager: EntityManager, layerId: string): Promise<VectorTileLayer | null> {
  const parsed = parseVectorLayerId(layerId);
  if (!parsed) {
    return null;
  }
  const schema = process.env.POSTGRES_SCHEMA;
  const [row]: {
    dataset_id: string;
    dataset_slug: string;
    soil_property_id: string;
    soil_property: string;
    procedure_id: string | null;
    procedure: string | null;
  }[] = await entityManager.query(
    `SELECT ds.id AS dataset_id, ds.slug AS dataset_slug, sp.id AS soil_property_id, sp.slug AS soil_property,
            proc.id AS procedure_id, proc.slug AS procedure
     FROM ${schema}.datasets ds
     CROSS JOIN ${schema}.soil_properties sp
     LEFT JOIN ${schema}.procedures proc ON ${namedBySlug('proc', EntityType.PROCEDURE, '$3::text')}
     WHERE ${namedBySlug('ds', EntityType.DATASET, '$1::text')}
       AND ${namedBySlug('sp', EntityType.SOIL_PROPERTY, '$2::text')}
     LIMIT 1`,
    [parsed.dataset, parsed.soilProperty, parsed.procedure],
  );
  if (!row || (parsed.procedure !== null && row.procedure_id === null)) {
    return null;
  }
  return {
    kind: 'vector',
    id: vectorLayerId(row.dataset_slug, row.soil_property, row.procedure),
    datasetId: row.dataset_id,
    datasetSlug: row.dataset_slug,
    soilPropertyId: row.soil_property_id,
    procedureId: row.procedure_id,
  };
}
