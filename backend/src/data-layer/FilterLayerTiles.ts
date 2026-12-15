import { EntityManager } from 'typeorm';
import { DataFilter } from '../interfaces/DatasetFilter';
import { EntityType, IngestionStatus } from '../types/data';
import { parseVectorLayerId, vectorLayerId } from '../utils/filterLayers';
import { getEnabledRasterFilterTables } from './EnabledRasterFilters';
import { BUFFER, CELL_ZOOM_OFFSET, EXTENT, mvtOrNull, TileAddress, tileLonLatBounds, withinMercatorSql } from './MapTiles';
import { RASTER_TILE_CELLS, RasterTileSource } from './RasterTiles';
import { tileColumnSql, tileRowSql } from './SoilIndex';
import {
  buildObservationCriteria,
  buildRasterSql,
  effectiveLayer,
  listedDatasetWhere,
  mayMatchDatasetLayers,
  selectGeometryPiecesByIds,
} from './SoilDataStorage';
import { VIEWPORT_GEOMETRY_IDS_PARAM, viewportAoiParams, viewportAoiSql } from './ViewportAoi';

/** The one MVT layer of every Filter Layer tile. */
export const FILTER_TILE_LAYER = 'values';

// MVT feature ids are integers, and MapLibre holds them exactly below 2^53
const FEATURE_ID_MASK = 2 ** 53 - 1;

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
  datasetSlug: string;
  source: RasterTileSource;
}

export type TileLayer = VectorTileLayer | RasterTileLayer;

/** Rows of `alias` named by the slug in `param`: its current slug or an old one (docs/adr/0071). */
const namedBySlug = (alias: string, entityType: EntityType, param: string): string =>
  `${alias}.deleted_at IS NULL
   AND (${alias}.slug = ${param}
     OR ${alias}.id IN (SELECT entity_id FROM ${process.env.POSTGRES_SCHEMA}.slug_history WHERE entity_type = '${entityType}' AND slug = ${param}))`;

/** The File a Raster Layer is read from, or null for an unknown or deleted one. */
export async function findRasterTileSource(entityManager: EntityManager, rasterLayerId: string): Promise<RasterTileSource | null> {
  const schema = process.env.POSTGRES_SCHEMA;
  const [row]: {
    file_path: string;
    wkt: string | null;
    band: number;
    nodata_value: number | null;
    west: number;
    south: number;
    east: number;
    north: number;
  }[] = await entityManager.query(
    `SELECT f.file_path, f.metadata->>'wkt' AS wkt, rl.band, rl.nodata_value,
            ST_XMin(rl.bbox) AS west, ST_YMin(rl.bbox) AS south, ST_XMax(rl.bbox) AS east, ST_YMax(rl.bbox) AS north
     FROM ${schema}.raster_layers rl
     INNER JOIN ${schema}.files f ON f.id = rl.file_id AND f.deleted_at IS NULL
     WHERE rl.id = $1 AND rl.deleted_at IS NULL`,
    [rasterLayerId],
  );
  if (!row) {
    return null;
  }
  return {
    filePath: row.file_path,
    wkt: row.wkt,
    band: row.band,
    nodataValue: row.nodata_value,
    bbox: [Number(row.west), Number(row.south), Number(row.east), Number(row.north)],
  };
}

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

/** A comma-joined list of licence slugs, deduplicated and sorted, or null when empty: MVT has no lists. */
const sortedLicensesSql = (commaJoined: string): string =>
  `NULLIF(array_to_string(ARRAY(SELECT DISTINCT l FROM unnest(string_to_array(${commaJoined}, ',')) l WHERE l <> '' ORDER BY l), ','), '')`;

/**
 * The FROM and WHERE of the Observations of a vector Filter Layer that the filter's criteria keep, on
 * the Features `where` keeps too, as `f`, `dl`, `ds`, `layer`, `obs`, `soil_property` and `license`.
 * Shared by the layer's tiles and its match check, so both read the same Observations.
 */
const layerObservationsSql = (filter: DataFilter, layer: VectorTileLayer, p: (value: unknown) => string, where: string[]): string => {
  const schema = process.env.POSTGRES_SCHEMA;
  const { whereClauses } = buildObservationCriteria(
    filter.parameters,
    p,
    { dataset: 'ds', layer: 'layer', soilProperty: 'soil_property', license: 'license' },
    { includeVisibility: true },
  );
  return `FROM ${schema}.features f
      INNER JOIN ${schema}.dataset_layers dl ON dl.feature_id = f.id
      INNER JOIN ${schema}.datasets ds ON ds.id = dl.dataset_id
      INNER JOIN ${schema}.layers layer ON layer.id = dl.layer_id
      INNER JOIN ${schema}.observations obs ON obs.dataset_layer_id = dl.id
      INNER JOIN ${schema}.soil_properties soil_property ON soil_property.id = dl.soil_property_id
      LEFT JOIN ${schema}.licenses license ON license.id = layer.license AND license.deleted_at IS NULL
      WHERE dl.dataset_id = ${p(layer.datasetId)}
        AND dl.soil_property_id = ${p(layer.soilPropertyId)}
        AND ${layer.procedureId === null ? 'obs.procedure_id IS NULL' : `obs.procedure_id = ${p(layer.procedureId)}`}
        ${[...where, ...whereClauses].map(clause => `AND ${clause}`).join('\n        ')}`;
};

/**
 * The CTEs the raster filters of a filter need, after an `aoi` CTE, and the predicate keeping a Feature
 * `f` in the filter's geometries and raster filters. `fence`, a predicate on `f`, is tried first, and
 * bounds the raster filters' match work too.
 */
const filterFeaturesSql = async (
  entityManager: EntityManager,
  filter: DataFilter,
  fence?: string,
): Promise<{ rasterCtes: string; inAoi: string }> => {
  const { ctes, usesMatchingFeatures } = buildRasterSql(filter, await getEnabledRasterFilterTables(entityManager), fence);
  const inAoi = usesMatchingFeatures
    ? 'f.id IN (SELECT id FROM matching_features)'
    : 'EXISTS (SELECT 1 FROM aoi WHERE ST_Intersects(f.geom, aoi.geom))';
  return {
    rasterCtes: ctes ? `,\n    ${ctes}` : '',
    inAoi: fence ? `${fence} AND ${inAoi}` : inAoi,
  };
};

/**
 * Whether GET /data-filters/{filterId}/layers lists a vector Filter Layer for a caller who sees Datasets
 * in `statuses`: some Observation of it in the filter's geometries that the filter's criteria keep.
 * Stops at the first one, where listing the filter's layers reads all of them.
 */
export async function vectorLayerMatches(
  entityManager: EntityManager,
  filter: DataFilter,
  layer: VectorTileLayer,
  statuses: IngestionStatus[],
): Promise<boolean> {
  if (!mayMatchDatasetLayers(filter)) {
    return false;
  }
  const params: unknown[] = [filter.geometryIds];
  const p = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const { rasterCtes, inAoi } = await filterFeaturesSql(entityManager, filter);
  // The Dataset and Soil Property rules of the listing (matchingDatasetLayersSql, active_soil_properties there)
  const listed = [...listedDatasetWhere(statuses, p), 'soil_property.deleted_at IS NULL'];
  const sql = `WITH
    aoi AS MATERIALIZED (${selectGeometryPiecesByIds('$1')})${rasterCtes}
    SELECT EXISTS (SELECT 1 ${layerObservationsSql(filter, layer, p, [inAoi, ...listed])}) AS matches`;
  const [row]: { matches: boolean }[] = await entityManager.query(sql, params);
  return row?.matches ?? false;
}

/**
 * One tile of a vector Filter Layer as uncompressed MVT, or null when nothing of it is in the tile.
 * Reads the Observations of the layer's Dataset, Soil Property and procedure that the filter's
 * criteria keep, on the Features in the filter's geometries. From `detailZoom` up, each feature is
 * one Feature and year; below it, one point per cell and year, as Soil Index tiles (docs/adr/0043).
 */
export async function renderVectorTile(
  entityManager: EntityManager,
  filter: DataFilter,
  layer: VectorTileLayer,
  tile: TileAddress,
  detailZoom: number,
): Promise<Buffer | null> {
  const raw = tile.z >= detailZoom;
  const hasGeometries = filter.geometryIds.length > 0;
  const params: unknown[] = viewportAoiParams(tileLonLatBounds(tile, raw ? BUFFER / EXTENT : 0), filter.geometryIds);
  const p = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const [z, x, y] = [p(tile.z), p(tile.x), p(tile.y)];
  const envelope = `ST_TileEnvelope(${z}::int, ${x}::int, ${y}::int)`;

  const { rasterCtes, inAoi } = await filterFeaturesSql(entityManager, filter, 'f.geom && ST_MakeEnvelope($1, $2, $3, $4, 4326)');
  const effective = effectiveLayer('layer', 'ds');

  // Which part of the filter's geometries a Feature must meet to be in this tile.
  // Zoom ≥ detail: a Feature is drawn as itself, cut at the tile edge, so only the part
  // inside the tile (and its render buffer) matters. Below it: a Feature goes into the cell
  // of its point, and only the tile holding that point draws it. A polygon can meet the
  // filter only on the other side of a tile edge from its point, so test the whole geometries:
  // a cut copy would drop it from every tile.
  const aoiSql = raw || !hasGeometries ? viewportAoiSql(hasGeometries) : selectGeometryPiecesByIds(VIEWPORT_GEOMETRY_IDS_PARAM);

  // per_feature: one row per Feature and year, summing the Observations it averages
  const ctes = `WITH
    aoi AS MATERIALIZED (${aoiSql})${rasterCtes},
    per_feature AS (
      SELECT f.id AS feature_id,
             LEFT(layer.sampling_date, 4)::int AS year,
             ANY_VALUE(f.geom) AS geom,
             SUM(obs.value) AS total,
             COUNT(*) AS count,
             MIN(obs.value) AS min,
             MAX(obs.value) AS max,
             MIN(${effective.minDepth}) AS min_depth,
             MAX(${effective.maxDepth}) AS max_depth,
             -- A Layer without a licence has its Dataset's (CONTEXT.md)
             string_agg(CASE WHEN layer.license IS NULL THEN array_to_string(ds.licenses, ',') ELSE license.slug END, ',') AS licenses
      ${layerObservationsSql(filter, layer, p, [inAoi])}
      GROUP BY f.id, year
    )`;

  const rawSql = `${ctes}
    SELECT ST_AsMVT(features, '${FILTER_TILE_LAYER}', ${EXTENT}, 'geom', 'id') AS mvt
    FROM (
      SELECT hashtextextended(concat_ws(':', feature_id, year), 0) & ${FEATURE_ID_MASK}::bigint AS id,
             feature_id::text AS feature_id,
             (total / count)::real AS value,
             min::real AS "min",
             max::real AS "max",
             count::int AS "count",
             year,
             min_depth,
             max_depth,
             ${sortedLicensesSql('licenses')} AS licenses,
             ST_AsMVTGeom(ST_Transform(${withinMercatorSql('geom')}, 3857), ${envelope}, ${EXTENT}, ${BUFFER}, true) AS geom
      FROM per_feature
    ) features
    WHERE features.geom IS NOT NULL`;

  // As cellTileSql in SoilIndexTiles: a Feature is in the one cell its representative point falls in,
  // and the cell's point is at the centroid of its Features' points.
  const cellZoom = `${z}::int + ${CELL_ZOOM_OFFSET}`;
  const cellSql = `${ctes}
    SELECT ST_AsMVT(cells, '${FILTER_TILE_LAYER}', ${EXTENT}, 'geom', 'id') AS mvt
    FROM (
      SELECT hashtextextended(concat_ws(':', ${z}::int, cx, cy, year), 0) & ${FEATURE_ID_MASK}::bigint AS id,
             (SUM(total) / SUM(count))::real AS value,
             MIN(min)::real AS "min",
             MAX(max)::real AS "max",
             SUM(count)::int AS "count",
             year,
             MIN(min_depth) AS min_depth,
             MAX(max_depth) AS max_depth,
             ${sortedLicensesSql("string_agg(licenses, ',')")} AS licenses,
             ST_AsMVTGeom(ST_SetSRID(ST_MakePoint(AVG(ST_X(projected)), AVG(ST_Y(projected))), 3857), ${envelope}, ${EXTENT}, 0, false) AS geom
      FROM (
        SELECT pointed.*,
               ST_Transform(${withinMercatorSql('pointed.point')}, 3857) AS projected,
               ${tileColumnSql('pointed.point', cellZoom)} AS cx,
               ${tileRowSql('pointed.point', cellZoom)} AS cy
        FROM (SELECT per_feature.*, ST_PointOnSurface(per_feature.geom) AS point FROM per_feature) pointed
      ) placed
      WHERE cx >> ${CELL_ZOOM_OFFSET} = ${x}::int AND cy >> ${CELL_ZOOM_OFFSET} = ${y}::int
      GROUP BY cx, cy, year
    ) cells`;

  const [row]: { mvt: Buffer | null }[] = await entityManager.query(raw ? rawSql : cellSql, params);
  return mvtOrNull(row);
}

/**
 * A raster tile's cell values as uncompressed MVT, or null when none is drawn. `values` holds one
 * value per cell of the RASTER_TILE_CELLS grid, row by row from the north-west, null for no value. Each
 * cell with a value is a square, kept when its centre is in the filter's geometries.
 */
export async function renderRasterTile(
  entityManager: EntityManager,
  filter: DataFilter,
  tile: TileAddress,
  values: (number | null)[],
): Promise<Buffer | null> {
  const params: unknown[] = viewportAoiParams(tileLonLatBounds(tile), filter.geometryIds);
  const p = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };
  const envelope = `ST_TileEnvelope(${p(tile.z)}::int, ${p(tile.x)}::int, ${p(tile.y)}::int)`;
  const n = p(RASTER_TILE_CELLS);
  const sql = `WITH
    aoi AS MATERIALIZED (${viewportAoiSql(filter.geometryIds.length > 0)}),
    tile AS (SELECT ST_XMin(e) AS west, ST_YMax(e) AS north, (ST_XMax(e) - ST_XMin(e)) / ${n}::int AS side FROM ${envelope} e),
    cells AS (
      SELECT cell.value, (cell.i - 1) / ${n}::int AS row, (cell.i - 1) % ${n}::int AS col
      FROM unnest(${p(values)}::float8[]) WITH ORDINALITY AS cell(value, i)
      WHERE cell.value IS NOT NULL
    ),
    squares AS (
      SELECT cells.value,
             ST_MakeEnvelope(west + col * side, north - (row + 1) * side, west + (col + 1) * side, north - row * side, 3857) AS square
      FROM cells CROSS JOIN tile
    )
    SELECT ST_AsMVT(features, '${FILTER_TILE_LAYER}', ${EXTENT}, 'geom') AS mvt
    FROM (
      SELECT value::real AS value, ST_AsMVTGeom(square, ${envelope}, ${EXTENT}, 0, true) AS geom
      FROM squares
      WHERE EXISTS (SELECT 1 FROM aoi WHERE ST_Intersects(aoi.geom, ST_Transform(ST_Centroid(squares.square), 4326)))
    ) features
    WHERE features.geom IS NOT NULL`;
  const [row]: { mvt: Buffer | null }[] = await entityManager.query(sql, params);
  return mvtOrNull(row);
}
