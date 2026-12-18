import type GeoTIFF from 'geotiff';
import type { GeoTIFFImage } from 'geotiff';
import { fromFile, fromUrl } from 'geotiff';
import type { Polygon } from 'geojson';
import * as turf from '@turf/turf';
import FileService from '../services/FileService';
import ConfigService from '../services/ConfigService';
import { StorageModes } from '../types/enums';
import { GdalCLI, type Envelope, type GdalInfoBand, type GdalInfoOutput } from './GdalCLI';
import { log } from './logger';

export interface RasterMeta {
  nodata: number | null;
  resolution: number;
  bbox: Polygon;
  epsg?: number;
  wkt?: string;
}

const RESOLUTION_UNAVAILABLE = -1;

// Points per side of the lattice sampled across a raster whose corners don't all reproject
const ENVELOPE_SAMPLES_PER_SIDE = 21;

/**
 * Opens a GeoTIFF for reading, handling S3 (presigned URL) and local file paths. On S3 the reads go
 * through a URL valid for `urlLifetimeS` seconds (getPresignedUrl's default when not given), so it
 * must outlast them.
 */
export async function openTiff(storagePath: string, urlLifetimeS?: number): Promise<GeoTIFF> {
  const config = ConfigService.getStorageConfig();
  const { mainFilePath } = await FileService.getMainFilePath(storagePath);
  return config.storageMode === StorageModes.S3
    ? fromUrl(await FileService.getPresignedUrl(storagePath, urlLifetimeS))
    : fromFile(mainFilePath);
}

/**
 * Reads the nodata value from a geotiff.js image's file directory.
 * Returns NaN when no nodata tag is present.
 */
export function nodataFromImage(image: GeoTIFFImage): number {
  const raw: string | undefined = image.fileDirectory.getValue('GDAL_NODATA');
  return raw === undefined ? Number.NaN : parseGdalNodata(raw);
}

/** A GDAL_NODATA tag's text as a number. GDAL spells infinite markers `inf` and `-inf`, which parseFloat reads as NaN. */
export function parseGdalNodata(raw: string): number {
  // The tag's text ends in a NUL
  const text = raw.replace(/\0/g, '').trim();
  const infinite = /^([+-]?)inf(?:inity)?$/i.exec(text);
  if (infinite) return infinite[1] === '-' ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY;
  return Number.parseFloat(text);
}

/** A nodata value as GDAL spells it: `nan`, `inf`, `-inf`, or the number. */
export function formatGdalNodata(value: number): string {
  if (Number.isNaN(value)) return 'nan';
  if (value === Number.POSITIVE_INFINITY) return 'inf';
  if (value === Number.NEGATIVE_INFINITY) return '-inf';
  return String(value);
}

function haversineDistanceMeters([lon1, lat1]: [number, number], [lon2, lat2]: [number, number]): number {
  const earthRadiusM = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusM * Math.asin(Math.sqrt(a));
}

// A CRS's WKT is identified by its outermost keyword: PROJCRS/PROJCS for projected, GEOGCRS/GEOGCS
// for geographic. A projected CRS's WKT2 form wraps a BASEGEOGCRS definition, whose keyword contains
// "GEOGCRS" as a substring, so the projected check must run first.
export function isGeographicCrs(wkt?: string): boolean {
  if (!wkt) return true;
  if (/PROJCRS\[|PROJCS\[/.test(wkt)) return false;
  return /GEOGCRS\[|GEOGCS\[/.test(wkt);
}

// The unit a projected CRS's coordinates are in. WKT2 states it on each AXIS (or once after them
// all) following CS[...]; WKT1 states it as PROJCS's own UNIT, after PROJECTION and its PARAMETERs.
// Every unit before those — the ellipsoid's, a conversion parameter's — measures something else,
// and is in metres even for a CRS whose coordinates are in feet.
const AXIS_UNIT = /(?:\bCS\[|\bPROJECTION\[)[\s\S]*?\b(?:LENGTHUNIT|UNIT)\["([^"]*)",\s*([^,\]\s]+)/;

/**
 * Whether a projected CRS's axis unit is already meters, per its WKT (A pixel's ground
 * size is then just its native width/height for an equidistant projection).
 */
export function isMetricProjectedCrs(wkt?: string): boolean {
  const match = wkt ? AXIS_UNIT.exec(wkt) : null;
  return !!match && /^met(?:re|er)$/i.test(match[1]!) && Number(match[2]) === 1;
}

/**
 * The raster's extent in EPSG:4326, given its native extent in its own CRS's units.
 *
 * raster_layers.bbox is always stored in EPSG:4326, so a raster kept in its native CRS has its
 * extent reprojected here — the same way computeRasterFootprints reprojects footprint geometries
 * — rather than storing native-CRS coordinates mislabeled as degrees.
 *
 * A lattice of points across the raster is sampled, keeping the envelope of the ones that
 * reproject, rather than gdalinfo's wgs84Extent, which holds the four corners alone. A projected
 * raster's edges curve in EPSG:4326 (an Alaska Albers raster's top edge bulges ~4° north of its
 * top corners), and an interrupted projection (Goode Homolosine) can leave corners in the gaps
 * between its lobes or off the globe. Throws when no point reprojects: such a raster has no ground
 * to place. The envelope has west > east when the raster crosses the antimeridian.
 */
export async function wgs84Envelope(info: GdalInfoOutput, xMin: number, yMin: number, xMax: number, yMax: number): Promise<Envelope> {
  const wkt = info.coordinateSystem?.wkt;
  const epsg = GdalCLI.extractEpsgFromWkt(wkt);
  // A projected CRS always needs reprojecting, whether or not it has a registered EPSG code
  if (isGeographicCrs(wkt) && (epsg === undefined || epsg === 4326)) {
    return [Math.min(xMin, xMax), Math.min(yMin, yMax), Math.max(xMin, xMax), Math.max(yMin, yMax)];
  }

  const n = ENVELOPE_SAMPLES_PER_SIDE;
  const lattice = Array.from({ length: n * n }, (_, k): [number, number] => [
    xMin + ((xMax - xMin) * Math.floor(k / n)) / (n - 1),
    yMin + ((yMax - yMin) * (k % n)) / (n - 1),
  ]);
  const reprojected = (await GdalCLI.transformPoints(wkt!, lattice)).filter(point => point.every(Number.isFinite));
  if (reprojected.length === 0) {
    throw new Error("No point across the raster's extent reprojects to EPSG:4326");
  }
  return GdalCLI.lonLatEnvelope(reprojected);
}

/** A raster's extent in its own CRS, from its geoTransform: [xMin, yMin, xMax, yMax]. */
export function nativeExtent(info: GdalInfoOutput): [number, number, number, number] {
  const gt = info.geoTransform;
  if (!gt) throw new Error('Raster has no geoTransform');
  const [width, height] = info.size ?? [0, 0];
  const xMin = gt[0]!;
  const yMax = gt[3]!;
  return [xMin, yMax + height * gt[5]!, xMin + width * gt[1]!, yMax];
}

/** A raster file's extent in EPSG:4326 (see wgs84Envelope): west > east when it crosses the antimeridian. */
export async function rasterWgs84Envelope(cogPath: string): Promise<Envelope> {
  const { mainFilePath } = await FileService.getMainFilePath(cogPath);
  const info = await GdalCLI.gdalinfo(mainFilePath);
  return wgs84Envelope(info, ...nativeExtent(info));
}

/** An envelope's width in degrees of longitude, across the antimeridian when it crosses it. */
export function envelopeWidthDeg([west, , east]: Envelope): number {
  return west > east ? east + 360 - west : east - west;
}

/**
 * Reads raster metadata (nodata, pixel resolution, bbox) via gdalinfo for one band.
 *
 * `resolution` and `bbox` are properties of the file and identical for every band;
 * `nodata` is read from the requested band. `band` is 1-based, matching GDAL.
 */
export async function analyzeRasterMeta(cogPath: string, band: number): Promise<RasterMeta> {
  const { mainFilePath } = await FileService.getMainFilePath(cogPath);
  const info = await GdalCLI.gdalinfo(mainFilePath);

  const [xMin, yMin, xMax, yMax] = nativeExtent(info);
  const pixW = info.geoTransform![1]!;

  const nodata: number | null = info.bands?.[band - 1]?.noDataValue ?? null;

  const wkt = info.coordinateSystem?.wkt;
  let resolution: number;
  if (isGeographicCrs(wkt)) {
    resolution = geographicResolutionM(pixW);
  } else {
    // Projected CRS units aren't necessarily meters (e.g. state-plane feet), so measure the ground
    // distance across one pixel — at the raster's centre, since its corners are the likeliest
    // points to fall in a gap of an interrupted projection, or off the globe.
    const centreX = (xMin + xMax) / 2;
    const centreY = (yMin + yMax) / 2;
    const [start, end] = await GdalCLI.transformPoints(wkt!, [
      [centreX, centreY],
      [centreX + pixW, centreY],
    ]);
    const measured = haversineDistanceMeters(start!, end!);
    if (Number.isFinite(measured)) {
      resolution = Math.round(measured);
    } else if (isMetricProjectedCrs(wkt)) {
      log.warn("Could not reproject the raster's centre pixel; storing its native width as resolution_m", { cogPath, band, wkt });
      resolution = Math.round(Math.abs(pixW));
    } else {
      log.warn("Could not reproject the raster's centre pixel; storing resolution_m as unavailable", { cogPath, band, wkt });
      resolution = RESOLUTION_UNAVAILABLE;
    }
  }

  // raster_layers.bbox is a single Polygon that queries test with &&, so a raster crossing the
  // antimeridian is stored as the whole band of longitude it lies in: a Polygon spanning ±180° by
  // its west and east edges would instead cover every longitude but the raster's own. The Raster
  // Load records its true edges as the File's bbox_wgs84 (rasterWgs84Envelope).
  const [west, south, east, north] = await wgs84Envelope(info, xMin, yMin, xMax, yMax);
  const bbox: Polygon = turf.bboxPolygon(west > east ? [-180, south, 180, north] : [west, south, east, north]).geometry;
  const epsg = GdalCLI.extractEpsgFromWkt(wkt);

  return {
    nodata,
    resolution,
    bbox,
    ...(epsg !== undefined && { epsg }),
    ...(wkt && { wkt }),
  };
}

// gdalinfo's raster attribute table codes
const RAT_STRING = 2;
const RAT_NAME = 2;
const RAT_MIN = 3;
const RAT_MAX = 4;
const RAT_MIN_MAX = 5;

/**
 * The class labels a band carries, as `{ pixel value: label }`: from its raster attribute table, else
 * its category names, else a `CLASSES` metadata item (see classesPairs). Undefined when it has none
 * that name a whole-number value. A value that repeats keeps its first label; several values may
 * share one.
 */
export function categoryLabels(band: GdalInfoBand | undefined, info?: GdalInfoOutput): Record<string, string> | undefined {
  return (
    toLabels(band?.rat ? ratPairs(band.rat) : []) ??
    toLabels(info?.rat ? ratPairs(info.rat) : []) ??
    toLabels((band?.categories ?? []).map((label, value): [unknown, number] => [label, value])) ??
    toLabels(classesPairs(band, info))
  );
}

function toLabels(pairs: Array<[unknown, number]>): Record<string, string> | undefined {
  const labels: Record<string, string> = {};
  for (const [label, value] of pairs) {
    const name = typeof label === 'string' ? label.trim() : '';
    if (!name || !Number.isInteger(value) || String(value) in labels) continue;
    labels[String(value)] = name;
  }
  return Object.keys(labels).length > 0 ? labels : undefined;
}

/**
 * A `CLASSES` metadata item holding `{ "pixel value": "label" }` JSON, as SoilHive's raster exports
 * write it. A GeoTIFF keeps it inside the file, unlike its attribute table. The band's own item wins;
 * the dataset's counts only in a single-band file, as it names no band. Malformed JSON is ignored.
 */
function classesPairs(band: GdalInfoBand | undefined, info: GdalInfoOutput | undefined): Array<[unknown, number]> {
  const raw = band?.metadata?.['']?.['CLASSES'] ?? (info?.bands?.length === 1 ? info.metadata?.['']?.['CLASSES'] : undefined);
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
  return Object.entries(parsed).map(([value, label]): [unknown, number] => [label, value.trim() ? Number(value) : NaN]);
}

function ratPairs(rat: NonNullable<GdalInfoBand['rat']>): Array<[unknown, number]> {
  const fields = rat.fieldDefn ?? [];
  const label = fields.find(f => f.usage === RAT_NAME) ?? fields.find(f => f.type === RAT_STRING);
  if (!label) return [];
  const value = fields.find(f => f.usage === RAT_MIN_MAX) ?? fields.find(f => /^value$/i.test(f.name) && f.type !== RAT_STRING);
  // Rows that each span a range of values cannot name one pixel value
  if (!value && fields.some(f => f.usage === RAT_MIN || f.usage === RAT_MAX)) return [];
  return (rat.row ?? []).map(row => {
    if (value) return [row.f[label.index], Number(row.f[value.index])];
    // Without a value column, a row's position is its value, offset when the rows are value bins
    return [row.f[label.index], (rat.row0Min ?? 0) + row.index * (rat.binSize ?? 1)];
  });
}

const textOf = (value: string | undefined): string | undefined => {
  const text = value?.trim();
  return text ? text : undefined;
};

// `Band 1`, `layer_2`, `b3`, `4`: a name that only numbers the band says nothing about it
const NUMBERS_THE_BAND = /^(?:band|layer|b)?[\s_-]*\d*$/i;

/**
 * What the file calls a band: its description, else the `long_name` item of its default metadata
 * domain. Nothing when the only name numbers the band.
 */
export function bandDescription(band: GdalInfoBand): string | undefined {
  return [band.description, band.metadata?.['']?.['long_name']].map(textOf).find(text => text && !NUMBERS_THE_BAND.test(text));
}

/** The band's unit, else the `units` item of its default metadata domain. */
export function bandUnit(band: GdalInfoBand): string | undefined {
  return textOf(band.unit) ?? textOf(band.metadata?.['']?.['units']);
}

/** The overview factors of every Raster Filter: its overview tables are named o_<factor>_<table>. */
export const RASTER_FILTER_OVERVIEW_FACTORS = [2, 4, 8, 16, 32] as const;

// Assumed for a Raster Filter whose resolution is unknown: Land Cover 2019's, which the overview choice was tuned on
const DEFAULT_RASTER_FILTER_RESOLUTION_M = 100;

/** A Raster Filter's base table and its overview tables. */
export const rasterFilterTables = (table: string): string[] => [table, ...RASTER_FILTER_OVERVIEW_FACTORS.map(f => `o_${f}_${table}`)];

// The id is the base table's name, and the longest overview's (o_32_<id>) must fit Postgres' 63 characters
const RASTER_FILTER_ID_MAX_LENGTH = 58;

/**
 * The nth id to try for a Raster Filter named `name`: the name in snake_case ASCII, prefixed with
 * `rf_` unless it starts with a letter, and suffixed with `_<n>` from the second try on.
 */
export const rasterFilterId = (name: string, n = 1): string => {
  const words = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  const base = /^[a-z]/.test(words) ? words : `rf_${words}`;
  const suffix = n > 1 ? `_${n}` : '';
  return `${base.slice(0, RASTER_FILTER_ID_MAX_LENGTH - suffix.length).replace(/_+$/, '')}${suffix}`;
};

/** A geographic raster's resolution_m: the ground width of one pixel at the equator. */
export const geographicResolutionM = (pixelWidthDegrees: number): number => Math.round(Math.abs(pixelWidthDegrees) * 111320);

/**
 * Returns the PostGIS table name to query given an AOI area in m².
 *
 * Strategy: pick the coarsest overview whose effective pixel size
 * still keeps the AOI represented by at least ~TARGET_PIXELS pixels.
 * If the AOI is small (high detail needed), use the base table.
 *
 * @param table           - e.g. "land_cover"
 * @param aoiAreaM2       - total input AOI size in square meters
 * @param baseResolutionM - the base table's pixel size; null when unknown
 */
export const selectOverviewTable = (table: string, aoiAreaM2: number, baseResolutionM: number | null = null): string => {
  const TARGET_PIXELS = 512;
  const basePixelSizeM = baseResolutionM && baseResolutionM > 0 ? baseResolutionM : DEFAULT_RASTER_FILTER_RESOLUTION_M;

  for (const factor of [...RASTER_FILTER_OVERVIEW_FACTORS].reverse()) {
    const pixelSizeM = basePixelSizeM * factor;
    const pixelAreaM2 = pixelSizeM ** 2;
    const pixelCount = aoiAreaM2 / pixelAreaM2;
    if (pixelCount >= TARGET_PIXELS) {
      return `o_${factor}_${table}`;
    }
  }

  return table;
};

/** The table a Run reads a Raster Filter's pixels from to make Aggregation Units, and its pixel size. */
export interface RasterUnitLevel {
  table: string;
  resolutionM: number;
}

/**
 * The finest of a Raster Filter's tables (base, then `o_2` to `o_32`) that covers the AOI's bounding
 * box in at most `maxPixels` pixels; undefined when even the coarsest is over (docs/adr/0086). Unlike
 * selectOverviewTable, which aims at a few hundred pixels to mask, this aims at the most pixels the
 * budget allows: a Unit must place a sampling point, not just tell where data may be.
 *
 * The box, not the AOI's own area: the tiles the AOI touches are merged into one raster over the
 * box, so two small geometries far apart read every pixel between them. Counting the area would
 * pick the finest level for them, then build a raster thousands of times over the budget, or one
 * past PostGIS's 65535 pixels a side, which fails with no clear error.
 *
 * Counted in square degrees, as the tables are in EPSG:4326: a pixel's ground area shrinks away
 * from the equator, so counting in square metres would read too many pixels at high latitudes.
 *
 * @param table             - the Raster Filter's id, which is its base table
 * @param existing          - the tables that exist: an install may lack some overviews
 * @param extentAreaDeg2    - the area of the AOI's bounding box in square degrees
 * @param basePixelDeg      - [width, height] of a base pixel in degrees
 * @param maxPixels         - MAX_RASTER_UNIT_PIXELS
 */
export const selectRasterUnitLevel = (
  table: string,
  existing: Set<string>,
  extentAreaDeg2: number,
  [baseWidthDeg, baseHeightDeg]: [number, number],
  maxPixels: number,
): RasterUnitLevel | undefined => {
  for (const factor of [1, ...RASTER_FILTER_OVERVIEW_FACTORS]) {
    const name = factor === 1 ? table : `o_${factor}_${table}`;
    if (!existing.has(name)) continue;
    const pixelAreaDeg2 = Math.abs(baseWidthDeg * baseHeightDeg) * factor ** 2;
    if (extentAreaDeg2 / pixelAreaDeg2 <= maxPixels) {
      return { table: name, resolutionM: geographicResolutionM(baseWidthDeg * factor) };
    }
  }
  return undefined;
};
