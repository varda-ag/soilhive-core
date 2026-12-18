import { EntityManager } from 'typeorm';
import { IngestionStatus } from '../types/data';
import { getRawTableName } from '../utils/utils';
import { standardDepthRangeOf } from '../utils/standardDepthRange';
import type { Envelope } from '../utils/GdalCLI';

/**
 * A Raster Layer that may supply Reference values for a File (docs/adr/0093): one of a Soil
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

/** A candidate for a raster Band: its Dataset's name is kept for the Band's Cleaning Report. */
export interface RasterReferenceCandidate extends ReferenceCandidate {
  datasetName: string;
}

/**
 * A raster Band keeps only candidates whose valid pixels over it are at least this share of the best
 * candidate's: a map that leaves noticeably more of the Band without a value is never chosen for
 * being finer or closer in time.
 */
export const REFERENCE_VALID_PIXEL_FLOOR = 0.95;

interface CandidateRow {
  raster_layer_id: string;
  dataset_id: string;
  dataset_slug: string;
  dataset_name: string;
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
}

const candidatesSql = (extentCte: string): string => {
  const schema = process.env.POSTGRES_SCHEMA;
  return `WITH ${extentCte}
     SELECT
       rl.id AS raster_layer_id,
       ds.id AS dataset_id,
       ds.slug AS dataset_slug,
       ds.name AS dataset_name,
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
     CROSS JOIN extent ex
     INNER JOIN ${schema}.datasets ds ON ds.id = rl.dataset_id AND ${referenceSourceDatasetSql('ds')}
     INNER JOIN ${schema}.files f ON f.id = rl.file_id AND f.deleted_at IS NULL
     INNER JOIN ${schema}.soil_properties sp ON sp.id = rl.soil_property_id AND sp.deleted_at IS NULL
     WHERE rl.deleted_at IS NULL
       AND rl.nodata_value IS NOT NULL
       AND sp.property_acronym = ANY($1::text[])
       AND ex.geom IS NOT NULL
       -- The bounding box first, on its spatial index; then the footprint, which holds data
       AND rl.bbox && ex.geom
       AND EXISTS (
         SELECT 1
         FROM ${schema}.raster_layer_footprints rlf
         INNER JOIN ${schema}.raster_footprints fp ON fp.id = rlf.raster_footprint_id
         WHERE rlf.raster_layer_id = rl.id AND ST_Intersects(fp.geom, ex.geom)
       )
     ORDER BY rl.resolution_m, rl.created_at, rl.id`;
};

const toCandidate = (row: CandidateRow): ReferenceCandidate => ({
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
});

/**
 * The Raster Layers that may supply Reference values for `soilPropertyCodes` to the File `fileId`:
 * of one of those properties, in a Dataset referenceSourceDatasetSql accepts, not deleted, with a
 * declared no-data value, and whose footprint meets the File's extent.
 *
 * Ordered finest resolution first, then oldest: the
 * order the sampling walks them in. Depth and period are not filtered here; which candidate a row
 * takes depends on the row.
 */
export async function findReferenceCandidates(
  em: EntityManager,
  fileId: string,
  soilPropertyCodes: string[],
): Promise<ReferenceCandidate[]> {
  if (soilPropertyCodes.length === 0) return [];
  const extent = `extent AS (
       SELECT ST_SetSRID(ST_Extent(raw.geometry)::geometry, 4326) AS geom
       FROM ${process.env.POSTGRES_SCHEMA}.${getRawTableName(fileId)} raw
     )`;
  const rows: CandidateRow[] = await em.query(candidatesSql(extent), [soilPropertyCodes]);
  return rows.map(toCandidate);
}

const envelopeExtent = ([west, south, east, north]: Envelope): { cte: string; params: number[] } => ({
  cte:
    west > east
      ? `extent AS (SELECT ST_Collect(ST_MakeEnvelope($2::float8, $3::float8, 180, $5::float8, 4326), ST_MakeEnvelope(-180, $3::float8, $4::float8, $5::float8, 4326)) AS geom)`
      : `extent AS (SELECT ST_MakeEnvelope($2::float8, $3::float8, $4::float8, $5::float8, 4326) AS geom)`,
  params: [west, south, east, north],
});

/**
 * The candidates for a raster Band whose extent in EPSG:4326 is `envelope` (west > east when it
 * crosses the antimeridian), with the same conditions and order as findReferenceCandidates. The Band
 * is not a Raster Layer yet when it is converted, so its extent comes from the file itself, not
 * from a footprint.
 */
export async function findRasterReferenceCandidates(
  em: EntityManager,
  envelope: Envelope,
  soilPropertyCodes: string[],
): Promise<RasterReferenceCandidate[]> {
  if (soilPropertyCodes.length === 0) return [];
  const extent = envelopeExtent(envelope);
  const rows: CandidateRow[] = await em.query(candidatesSql(extent.cte), [soilPropertyCodes, ...extent.params]);
  return rows.map(row => ({ ...toCandidate(row), datasetName: row.dataset_name }));
}

/**
 * For each of `rasterLayerIds`, the share of its footprint that lies within `envelope`, 0 to 1, by
 * area: a national map over a national Band scores near 1, a global one near 0. A layer with no
 * footprint is left out. Asked only for the maps whose order depends on it (see overlapTies in
 * RasterReferenceService), since it reads every footprint piece of each.
 *
 * Only the pieces that cross the envelope's edge are cut: a piece the envelope covers counts whole,
 * and one whose bounding box misses it counts nothing. Areas are on the sphere rather than the
 * spheroid, which is close enough for a share.
 */
export async function referenceOverlapRatios(
  em: EntityManager,
  envelope: Envelope,
  rasterLayerIds: string[],
): Promise<Map<string, number>> {
  if (rasterLayerIds.length === 0) return new Map();
  const schema = process.env.POSTGRES_SCHEMA;
  const extent = envelopeExtent(envelope);
  const rows: { raster_layer_id: string; overlap_ratio: number | null }[] = await em.query(
    `WITH ${extent.cte}
     SELECT
       rlf.raster_layer_id,
       SUM(CASE
             WHEN NOT (fp.geom && ex.geom) THEN 0
             WHEN ST_CoveredBy(fp.geom, ex.geom) THEN ST_Area(fp.geom::geography, false)
             ELSE ST_Area(ST_Intersection(fp.geom, ex.geom)::geography, false)
           END) / NULLIF(SUM(ST_Area(fp.geom::geography, false)), 0) AS overlap_ratio
     FROM extent ex
     CROSS JOIN ${schema}.raster_layer_footprints rlf
     INNER JOIN ${schema}.raster_footprints fp ON fp.id = rlf.raster_footprint_id
     WHERE rlf.raster_layer_id = ANY($1::uuid[])
     GROUP BY rlf.raster_layer_id`,
    [rasterLayerIds, ...extent.params],
  );
  return new Map(rows.map(row => [row.raster_layer_id, Number(row.overlap_ratio ?? 0)]));
}
