import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { StatusCodes } from 'http-status-codes';
import { Geometry, MultiPolygon, Polygon } from 'geojson';
import FileService from '../../services/FileService';
import FilterService from '../../services/FilterService';
import { RequestData } from '../../interfaces/RequestData';
import { DataFilter, FilterCriteria } from '../../interfaces/DatasetFilter';
import RasterFilterEntity from '../../entities/RasterFilter';
import { existingRelations, withEnabled } from '../../data-layer/EnabledRasterFilters';
import { rasterFilterTables, selectRasterUnitLevel } from '../../utils/raster';
import { VectorFileMetadata } from '../../interfaces/File';
import { JobError } from '../../errors/JobError';
import { ErrorResponse } from '../../utils/error';
import { GdalCLI } from '../../utils/GdalCLI';
import { log } from '../../utils/logger';
import { round3 } from '../../utils/utils';
import { AggregationUnit } from './types';

const filterService = new FilterService();
const fileService = new FileService();

export interface ExtractedUnits {
  units: AggregationUnit[];
  unitIds: string[];
  /** Null when the units are the source Filter's own geometries: no file and no Raster Filter. */
  derivedFilterId: string | null;
}

/** The Raster Filter fields of a unit from a File or from the Filter's own geometries (docs/adr/0086). */
const NOT_FROM_A_RASTER_FILTER = { raster_filter_id: null, pixel_value: null, raster_resolution_m: null } as const;

const isPolygonal = (geometry: Geometry | null): geometry is Polygon | MultiPolygon =>
  geometry !== null && (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon');

/**
 * Reads the aggregation boundaries out of an uploaded file and turns each into an
 * Aggregation Unit — a UserGeometry — linked to a new Derived Filter.
 *
 * Everything that can reject the input is checked before a single row is written, so an
 * unusable file costs nothing and leaves nothing behind. `-limit maxUnits + 1` is what
 * makes that promise hold for size: memory is bounded by the cap regardless of how large
 * the file is, and without relying on the driver reporting a feature count (several
 * report none).
 *
 * Two deliberate differences from FileService.fileToDB, which reads files for ingestion:
 *  - no `-explodecollections`: a MultiPolygon farm of three disjoint parcels is ONE
 *    Aggregation Unit, and user_geometries stores MultiPolygon natively. Exploding would
 *    silently split one reporting area into three.
 *  - geometries go in through insertUserGeometry one at a time rather than in bulk SQL.
 *    That contract (ST_MakeValid exactly once, ON CONFLICT DO NOTHING) is fragile enough
 *    that its own source warns reimplementation drifts geom_hash and corrupts dedup; the
 *    unit cap is what makes paying per-geometry round trips affordable.
 */
export const extractUnitsFromFile = async (
  requestData: RequestData,
  input: { fileId: string; parameters: FilterCriteria; labelField?: string | undefined; maxUnits: number },
): Promise<ExtractedUnits> => {
  const { fileId, parameters, labelField, maxUnits } = input;

  const fileEntity = await fileService.getUnmappedFile(requestData, fileId).catch(error => {
    if (error instanceof ErrorResponse && error.status === StatusCodes.NOT_FOUND) {
      throw new JobError('RUN_FILE_NOT_FOUND', { file_id: fileId });
    }
    throw error;
  });

  // Absent metadata means the File was uploaded as non-spatial: nothing probed it, so it
  // has no CRS and no geometry to read (see CONTEXT.md — this is not "a failed upload").
  if (!fileEntity.metadata) {
    throw new JobError('RUN_FILE_NOT_SPATIAL', { file_id: fileId });
  }
  if (fileEntity.metadata.is_raster) {
    throw new JobError('RUN_FILE_IS_RASTER', { file_id: fileId });
  }
  const metadata = fileEntity.metadata as VectorFileMetadata;
  if (!metadata.epsg) {
    throw new JobError('RUN_MISSING_EPSG', { file_id: fileId });
  }
  // Re-checked here even though the enqueue path validates it: a processor must not
  // trust job data, which outlives the request that produced it.
  if (labelField && !metadata.field_names.includes(labelField)) {
    throw new JobError('RUN_UNKNOWN_LABEL_FIELD', { label_field: labelField });
  }

  const { mainFilePath, tempZipExtractPath } = await FileService.getMainFilePath(fileEntity.file_path).catch(error => {
    if (error instanceof ErrorResponse && error.status === StatusCodes.NOT_FOUND) {
      throw new JobError('RUN_FILE_NOT_FOUND', { file_id: fileId });
    }
    throw error;
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aggregation-units-'));
  const outputPath = path.join(tempDir, 'units.geojson');

  let features: { geometry: Geometry | null; id?: string | number; properties: Record<string, unknown> | null }[];
  try {
    const args = [
      '-f',
      'GeoJSON',
      outputPath,
      mainFilePath,
      ...(metadata.layer_name ? [metadata.layer_name] : []),
      '-s_srs',
      `EPSG:${metadata.epsg}`,
      '-t_srs',
      'EPSG:4326',
      // One more than the cap: reading exactly maxUnits could not distinguish a file
      // that fits from one that was silently cut off at the limit.
      '-limit',
      String(maxUnits + 1),
      ...(labelField ? ['-select', labelField] : []),
    ];
    await GdalCLI.ogr2ogr(args);
    const collection = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    features = collection.features ?? [];
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (tempZipExtractPath) {
      fs.rmSync(tempZipExtractPath, { recursive: true, force: true });
    }
  }

  if (features.length === 0) {
    throw new JobError('RUN_NO_UNITS', { file_id: fileId });
  }
  if (features.length > maxUnits) {
    throw new JobError('RUN_TOO_MANY_UNITS', { max_units: maxUnits });
  }
  const nonPolygonCount = features.filter(feature => !isPolygonal(feature.geometry)).length;
  if (nonPolygonCount > 0) {
    throw new JobError('RUN_NON_POLYGON_GEOMETRY', { count: nonPolygonCount, file_id: fileId });
  }

  // Canonicalisation deduplicates: two rows whose geometries are equivalent resolve to
  // the same UserGeometry, so the unit keeps both record ids (and both labels, joined)
  // rather than one row silently winning.
  const byUnit = new Map<string, { record_ids: number[]; labels: string[]; area_m2: number | null }>();
  for (const [index, feature] of features.entries()) {
    const geometry = feature.geometry as Polygon | MultiPolygon;
    const { id, area } = await filterService.insertUserGeometry(requestData, geometry);
    const recordId = typeof feature.id === 'number' ? feature.id : index + 1;
    const label = labelField ? feature.properties?.[labelField] : undefined;

    const existing = byUnit.get(id);
    if (existing) {
      existing.record_ids.push(recordId);
      if (label !== undefined && label !== null && !existing.labels.includes(String(label))) {
        existing.labels.push(String(label));
      }
    } else {
      byUnit.set(id, {
        record_ids: [recordId],
        labels: label !== undefined && label !== null ? [String(label)] : [],
        area_m2: area,
      });
    }
  }

  const unitIds = [...byUnit.keys()];
  const derivedFilter = await filterService.createDerivedFilter(requestData, {
    geometryIds: unitIds,
    parameters,
    source: { fileId: fileEntity.id },
    name: fileEntity.name,
  });

  log.info('Aggregation units extracted from file', {
    file_id: fileEntity.id,
    source_features: features.length,
    units: unitIds.length,
    derived_filter_id: derivedFilter.id,
  });

  return {
    unitIds,
    derivedFilterId: derivedFilter.id,
    units: unitIds.map(unitId => {
      const entry = byUnit.get(unitId)!;
      return {
        unit_id: unitId,
        label: entry.labels.length > 0 ? entry.labels.join('; ') : null,
        record_ids: entry.record_ids,
        area_m2: round3(entry.area_m2),
        raster_filtered: false,
        ...NOT_FROM_A_RASTER_FILTER,
      };
    }),
  };
};

/** `parameters` without `rasterFilterId` among its `raster_filters`, and without the key once none is left. */
export const withoutRasterFilter = (parameters: FilterCriteria, rasterFilterId: string): FilterCriteria => {
  const { raster_filters: rasterFilters, ...rest } = parameters;
  const others = Object.entries(rasterFilters ?? {}).filter(([id]) => id !== rasterFilterId);
  return others.length > 0 ? { ...rest, raster_filters: Object.fromEntries(others) } : rest;
};

/**
 * Raster Filter case (docs/adr/0086): each labelled pixel value of the Raster Filter found in the
 * Filter's AOI becomes one Aggregation Unit, the pixels holding it inside the AOI made into a
 * MultiPolygon, linked to a new Derived Filter.
 *
 * The pixels are read at one level for the whole AOI: the finest at which the AOI's bounding box
 * holds at most `maxPixels` pixels, since that box is the raster the clipped tiles are merged
 * into. The polygons are never simplified, so a map drawing them shows exactly the
 * areas the Run counted. As in extractUnitsFromFile, everything that can reject the input is
 * checked before a row is written.
 *
 * A pixel region inside one AOI piece is kept whole, and one crossing a piece's edge is cut by the
 * pieces it meets, as getVectorMaskCtes does for the raster mask. Regions of one value only touch
 * at corners, so collecting them gives a valid MultiPolygon without a union.
 */
export const unitsFromRasterFilter = async (
  requestData: RequestData,
  input: { filter: DataFilter; rasterFilterId: string; maxUnits: number; maxPixels: number },
): Promise<ExtractedUnits> => {
  const { filter, rasterFilterId, maxUnits, maxPixels } = input;
  const { entityManager } = requestData;
  const schema = process.env.POSTGRES_SCHEMA;
  if (filter.geometryIds.length === 0) {
    throw new JobError('RUN_NO_GEOMETRIES');
  }

  // Re-checked here even though the enqueue path validates it: the Raster Filter can be
  // deactivated or deleted while the job waits. The mappings are read once, so every Unit's
  // label comes from the same version of them, and later changes never reach this Run.
  const entity = await entityManager.getRepository(RasterFilterEntity).findOneBy({ id: rasterFilterId });
  const [rasterFilter] = entity ? await withEnabled(entityManager, [entity]) : [];
  if (!rasterFilter || !rasterFilter.active || !rasterFilter.enabled) {
    throw new JobError('RUN_RASTER_FILTER_UNAVAILABLE', { raster_filter_id: rasterFilterId });
  }
  const labels = new Map(Object.entries(rasterFilter.mappings ?? {}).map(([value, label]) => [Number(value), label]));
  // Values with no label make no Unit. When the Filter selects values of this Raster Filter, only
  // those do: it is not also applied as a mask (see withoutRasterFilter).
  const selected = filter.parameters.raster_filters?.[rasterFilterId]?.map(Number) ?? [];
  const values = [...labels.keys()].filter(value => selected.length === 0 || selected.includes(value));
  if (values.length === 0) {
    throw new JobError('RUN_NO_RASTER_UNITS', { raster_filter_id: rasterFilterId });
  }

  // The bounding box, not the area: the clipped tiles are merged into one raster over the whole box,
  // so geometries far apart, or one long thin geometry, cost every pixel between their parts too.
  const [aoi]: { extent_deg2: number | null }[] = await entityManager.query(
    `SELECT ST_Area(ST_Extent(ugs.geom)::geometry) AS extent_deg2
     FROM ${schema}.user_geometry_subdivisions ugs
     WHERE ugs.user_geometry_id = ANY($1::uuid[])`,
    [filter.geometryIds],
  );
  const [basePixel]: { width: number; height: number }[] = await entityManager.query(
    `SELECT ST_ScaleX(rast) AS width, ST_ScaleY(rast) AS height FROM ${schema}.${rasterFilterId} LIMIT 1`,
  );
  if (!basePixel) {
    throw new JobError('RUN_NO_RASTER_UNITS', { raster_filter_id: rasterFilterId });
  }
  const level = selectRasterUnitLevel(
    rasterFilterId,
    await existingRelations(entityManager, rasterFilterTables(rasterFilterId)),
    aoi?.extent_deg2 ?? 0,
    [basePixel.width, basePixel.height],
    maxPixels,
  );
  if (!level) {
    throw new JobError('RUN_RASTER_UNITS_AOI_TOO_LARGE', { raster_filter_id: rasterFilterId, max_pixels: maxPixels });
  }

  const rows: { pixel_value: number; geojson: string }[] = await entityManager.query(
    `WITH pieces AS MATERIALIZED (
       SELECT ugs.geom
       FROM ${schema}.user_geometry_subdivisions ugs
       WHERE ugs.user_geometry_id = ANY($1::uuid[])
     ), clipped AS MATERIALIZED (
       SELECT ST_Union(ST_Clip(rr.rast, pieces.geom, touched => TRUE)) AS rast
       FROM ${schema}.${level.table} rr
       JOIN pieces ON ST_Intersects(rr.rast, pieces.geom)
     ), regions AS MATERIALIZED (
       SELECT dp.val AS pixel_value, dp.geom
       FROM clipped
       CROSS JOIN LATERAL ST_DumpAsPolygons(clipped.rast, 1, TRUE) dp
       WHERE dp.val = ANY($2::float8[])
     ), in_aoi AS (
       SELECT r.pixel_value,
              CASE WHEN EXISTS (SELECT 1 FROM pieces p WHERE ST_Covers(p.geom, r.geom)) THEN r.geom
              ELSE (SELECT ST_Union(ST_MakeValid(ST_Intersection(p.geom, r.geom), 'method=structure'))
                    FROM pieces p WHERE p.geom && r.geom)
              END AS geom
       FROM regions r
     ), units AS (
       SELECT pixel_value, ST_Multi(ST_CollectionExtract(ST_Collect(geom), 3)) AS geom
       FROM in_aoi
       GROUP BY pixel_value
     )
     SELECT pixel_value, ST_AsGeoJSON(geom) AS geojson
     FROM units
     WHERE NOT ST_IsEmpty(geom)
     ORDER BY pixel_value`,
    [filter.geometryIds, values],
  );

  if (rows.length === 0) {
    throw new JobError('RUN_NO_RASTER_UNITS', { raster_filter_id: rasterFilterId });
  }
  if (rows.length > maxUnits) {
    throw new JobError('RUN_TOO_MANY_UNITS', { max_units: maxUnits });
  }

  // Values cover disjoint pixels, so no two of them canonicalise to the same UserGeometry.
  const units: AggregationUnit[] = [];
  for (const row of rows) {
    const { id, area } = await filterService.insertUserGeometry(requestData, JSON.parse(row.geojson) as MultiPolygon);
    units.push({
      unit_id: id,
      label: labels.get(row.pixel_value) ?? null,
      record_ids: [],
      area_m2: round3(area),
      raster_filtered: false,
      raster_filter_id: rasterFilterId,
      pixel_value: row.pixel_value,
      raster_resolution_m: level.resolutionM,
    });
  }

  const unitIds = units.map(unit => unit.unit_id);
  const derivedFilter = await filterService.createDerivedFilter(requestData, {
    geometryIds: unitIds,
    parameters: withoutRasterFilter(filter.parameters, rasterFilterId),
    source: { rasterFilterId },
    name: rasterFilter.name,
  });

  log.info('Aggregation units made from raster filter', {
    raster_filter_id: rasterFilterId,
    table: level.table,
    resolution_m: level.resolutionM,
    units: unitIds.length,
    derived_filter_id: derivedFilter.id,
  });

  return { unitIds, derivedFilterId: derivedFilter.id, units };
};

/** No-file case: the Aggregation Units are the source Filter's own UserGeometries. */
export const unitsFromFilter = async (requestData: RequestData, geometryIds: string[]): Promise<ExtractedUnits> => {
  if (geometryIds.length === 0) {
    throw new JobError('RUN_NO_GEOMETRIES');
  }
  const schema = process.env.POSTGRES_SCHEMA;
  const rows: { id: string; area: string | null }[] = await requestData.entityManager.query(
    `SELECT ug.id, ug.area FROM ${schema}.user_geometries ug WHERE ug.id = ANY($1::uuid[]) ORDER BY ug.id`,
    [geometryIds],
  );

  return {
    unitIds: rows.map(row => row.id),
    derivedFilterId: null,
    units: rows.map(row => ({
      unit_id: row.id,
      label: null,
      record_ids: [],
      area_m2: row.area !== null ? round3(Number(row.area)) : null,
      raster_filtered: false,
      ...NOT_FROM_A_RASTER_FILTER,
    })),
  };
};
