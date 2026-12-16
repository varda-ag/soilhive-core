import { EntityManager } from 'typeorm';
import { IngestionStatus } from '../types/data';
import { getRawTableName } from '../utils/utils';
import { standardDepthRangeOf } from '../utils/standardDepthRange';

/**
 * A Raster Layer that may supply Reference values for a File (docs/adr/0092): one of a Soil
 * Property the File's conversions need, covering part of the File's extent.
 */
export interface ReferenceCandidate {
  rasterLayerId: string;
  datasetId: string;
  datasetSlug: string;
  /** The subproperty code (`property_acronym`) the Raster Layer measures. */
  soilPropertyCode: string;
  /** Storage key of the Raster Layer's File (a COG). */
  filePath: string;
  /** The File's CRS as recorded at upload; null for Files that predate it (see resolveCrs). */
  wkt: string | null;
  band: number;
  /** Never null: a Raster Layer with no declared no-data value can't tell a gap from a value. */
  nodata: number;
  resolutionM: number;
  minDepth: number | null;
  maxDepth: number | null;
  /** Start of the Standard Depth Range holding the layer's midpoint; null when it has no depth. */
  depthRange: number | null;
  periodStart: string | null;
  periodStop: string | null;
  createdAt: Date;
}

/**
 * The Datasets whose Raster Layers may supply Reference values: published, public, not deleted.
 * Shared with the Bulk Load check, which refuses a load whose sources have since left it.
 */
export const referenceSourceDatasetSql = (alias: string = 'ds'): string =>
  `${alias}.deleted_at IS NULL AND ${alias}.status = '${IngestionStatus.PUBLISHED}' AND ${alias}.visibility = 'public'`;

/**
 * The Raster Layers that may supply Reference values for `soilPropertyCodes` to the File `fileId`:
 * of one of those properties, in a Dataset referenceSourceDatasetSql accepts, not deleted, with a
 * declared no-data value, and whose footprint meets the File's extent.
 *
 * The extent is worked out in the query (`file_extent`, the bounding box of the File's raw table),
 * so nothing about the File's geometry leaves the database. Ordered finest resolution first, then
 * oldest: the order the sampling walks them in. Depth and period are not filtered here;
 * which candidate a row takes depends on the row.
 */
export async function findReferenceCandidates(
  em: EntityManager,
  fileId: string,
  soilPropertyCodes: string[],
): Promise<ReferenceCandidate[]> {
  if (soilPropertyCodes.length === 0) return [];
  const schema = process.env.POSTGRES_SCHEMA;

  const rows: {
    raster_layer_id: string;
    dataset_id: string;
    dataset_slug: string;
    soil_property_code: string;
    file_path: string;
    wkt: string | null;
    band: number;
    nodata_value: number;
    resolution_m: number;
    min_depth: number | null;
    max_depth: number | null;
    reference_period_start: string | null;
    reference_period_stop: string | null;
    created_at: Date;
  }[] = await em.query(
    `WITH file_extent AS (
       SELECT ST_SetSRID(ST_Extent(raw.geometry)::geometry, 4326) AS geom
       FROM ${schema}.${getRawTableName(fileId)} raw
     )
     SELECT
       rl.id AS raster_layer_id,
       ds.id AS dataset_id,
       ds.slug AS dataset_slug,
       sp.property_acronym AS soil_property_code,
       f.file_path,
       f.metadata->>'wkt' AS wkt,
       rl.band,
       rl.nodata_value,
       rl.resolution_m,
       rl.min_depth,
       rl.max_depth,
       rl.reference_period_start,
       rl.reference_period_stop,
       rl.created_at
     FROM ${schema}.raster_layers rl
     CROSS JOIN file_extent fe
     INNER JOIN ${schema}.datasets ds ON ds.id = rl.dataset_id AND ${referenceSourceDatasetSql('ds')}
     INNER JOIN ${schema}.files f ON f.id = rl.file_id AND f.deleted_at IS NULL
     INNER JOIN ${schema}.soil_properties sp ON sp.id = rl.soil_property_id AND sp.deleted_at IS NULL
     WHERE rl.deleted_at IS NULL
       AND rl.nodata_value IS NOT NULL
       AND sp.property_acronym = ANY($1::text[])
       AND fe.geom IS NOT NULL
       -- The bounding box first, on its spatial index; then the footprint, which holds data
       AND rl.bbox && fe.geom
       AND EXISTS (
         SELECT 1
         FROM ${schema}.raster_layer_footprints rlf
         INNER JOIN ${schema}.raster_footprints fp ON fp.id = rlf.raster_footprint_id
         WHERE rlf.raster_layer_id = rl.id AND ST_Intersects(fp.geom, fe.geom)
       )
     ORDER BY rl.resolution_m, rl.created_at, rl.id`,
    [soilPropertyCodes],
  );

  return rows.map(row => ({
    rasterLayerId: row.raster_layer_id,
    datasetId: row.dataset_id,
    datasetSlug: row.dataset_slug,
    soilPropertyCode: row.soil_property_code,
    filePath: row.file_path,
    wkt: row.wkt,
    band: row.band,
    nodata: Number(row.nodata_value),
    resolutionM: Number(row.resolution_m),
    minDepth: row.min_depth,
    maxDepth: row.max_depth,
    depthRange: standardDepthRangeOf(row.min_depth, row.max_depth),
    periodStart: row.reference_period_start,
    periodStop: row.reference_period_stop,
    createdAt: row.created_at,
  }));
}
