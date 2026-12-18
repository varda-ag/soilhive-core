import type GeoTIFF from 'geotiff';
import type { GeoTIFFImage } from 'geotiff';
import type { MultiPolygon, Point, Polygon } from 'geojson';
import pLimit from 'p-limit';
import { EntityManager } from 'typeorm';
import { cleanedDepthsSql, samplingDateSql } from '../data-layer/CleaningCte';
import { findReferenceCandidates, type ReferenceCandidate } from '../data-layer/ReferenceLayers';
import { createReferenceTable, insertReferenceValues, type SampledReferenceValue } from '../data-layer/ReferenceTable';
import {
  AllTouchedSweep,
  aoiPolygons,
  collectTouchedPixels,
  gridFromImage,
  isFloat32Sample,
  isWgs84,
  nodataPredicate,
  polygonSetsInCrs,
  resolveCrs,
  toPixelSpace,
  URL_LIFETIME_S,
  WGS84,
  type PixelGrid,
} from '../data-layer/RasterPixels';
import { DataCleaningConfig } from '../interfaces/DataMapping';
import { GdalCLI } from '../utils/GdalCLI';
import { getErrorMessage } from '../utils/error';
import { log } from '../utils/logger';
import { nodataFromImage, openTiff } from '../utils/raster';
import { referenceValueNeeds } from '../utils/referenceValues';
import { standardDepthRangeOf } from '../utils/standardDepthRange';
import { getRawTableName } from '../utils/utils';

/**
 * Sampling Reference values from public maps for a vector File (docs/adr/0093), run by file-to-db
 * once the File's raw table is built. What is sampled is written to the File's reference table,
 * which the cleaning query reads: no map is read while a request waits.
 */

// Rows read, sampled and written at a time: bounds memory whatever the size of the File
const BATCH_ROWS = 5000;
// Bounds the pixels held for one polygon. A polygon touching more is given the mean of the first ones
// (in row order), which only a polygon of tens of thousands of km² on a fine map reaches.
const MAX_POLYGON_PIXELS = 250_000;
// Windows of one Raster Layer read at once
const READ_CONCURRENCY = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

/** A time span, in milliseconds since the epoch, both ends included. */
export interface DateSpan {
  first: number;
  last: number;
}

/** A row of the File as sampling sees it. */
export interface SamplingRow {
  recordId: number;
  geometry: Point | Polygon | MultiPolygon;
  /** Start of the Standard Depth Range of the row's cleaned depths; null when it has none. */
  depthRange: number | null;
  date: DateSpan | null;
}

/** Reads one Raster Layer at each row: its value there, or null when it has none (no data, or outside it). */
export type ReferenceSampler = (candidate: ReferenceCandidate, rows: SamplingRow[]) => Promise<(number | null)[]>;

export type ProgressCallback = (percentage: number, description: string) => Promise<void>;

/**
 * A date as SoilHive writes them (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, the last optionally followed by a
 * time) as the span it covers: a year is the whole year. Null for anything else.
 */
export function dateSpan(text: string | null | undefined): DateSpan | null {
  const match = text ? /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?:$|[T ])/.exec(text.trim()) : null;
  if (!match) return null;
  const year = Number(match[1]);
  const month = match[2] === undefined ? null : Number(match[2]);
  const day = match[3] === undefined ? null : Number(match[3]);
  if (month !== null && (month < 1 || month > 12)) return null;
  if (month === null) return { first: Date.UTC(year, 0, 1), last: Date.UTC(year + 1, 0, 1) - 1 };
  if (day === null) return { first: Date.UTC(year, month - 1, 1), last: Date.UTC(year, month, 1) - 1 };
  const first = Date.UTC(year, month - 1, day);
  // 2021-02-30 rolls over to March
  if (new Date(first).getUTCDate() !== day) return null;
  return { first, last: first + DAY_MS - 1 };
}

/** A Raster Layer's reference period as one span; a missing end takes the other's. Null when it has neither. */
export function periodSpan(start: string | null, stop: string | null): DateSpan | null {
  const from = dateSpan(start);
  const to = dateSpan(stop);
  if (!from && !to) return null;
  const first = (from ?? to)!.first;
  const last = (to ?? from)!.last;
  return { first: Math.min(first, last), last: Math.max(first, last) };
}

/**
 * How well a Raster Layer's period suits a row, lower is better: for a dated row, the time between
 * the two (0 when they overlap); for an undated one, the latest period first. A layer with no period
 * comes last either way.
 */
export function periodRank(candidate: Pick<ReferenceCandidate, 'periodStart' | 'periodStop'>, date: DateSpan | null): number {
  const period = periodSpan(candidate.periodStart, candidate.periodStop);
  if (!period) return Infinity;
  if (date) return Math.max(0, period.first - date.last, date.first - period.last);
  return -period.last;
}

/** Candidates of one resolution together, finest first, keeping their order (oldest first) within each. */
const byResolution = (candidates: ReferenceCandidate[]): ReferenceCandidate[][] => {
  const groups = new Map<number, ReferenceCandidate[]>();
  for (const candidate of candidates) {
    const group = groups.get(candidate.resolutionM);
    if (group) group.push(candidate);
    else groups.set(candidate.resolutionM, [candidate]);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
};

/**
 * The Reference value of one property for each row, from `candidates` (Raster Layers of that
 * property): by row index, rows no candidate has a value for left out.
 *
 * The finest resolution comes first, and a coarser map only fills the rows the finer ones left: in a
 * gap of a national map, or past its edge, the global one is used. A row is only matched to a map of
 * its own Standard Depth Range (a row with no depth only to one with no depth). Among maps of the
 * same resolution that all have a value for a row, its date decides: the period that overlaps it,
 * else the nearest; for an undated row the latest; on a tie the oldest map.
 */
export async function chooseReferenceValues(
  rows: SamplingRow[],
  candidates: ReferenceCandidate[],
  sample: ReferenceSampler,
): Promise<Map<number, { value: number; rasterLayerId: string }>> {
  const chosen = new Map<number, { value: number; rasterLayerId: string }>();
  let unresolved = rows.map((_, i) => i);
  for (const group of byResolution(candidates)) {
    if (unresolved.length === 0) break;
    const best = new Map<number, { value: number; candidate: ReferenceCandidate; rank: number }>();
    for (const candidate of group) {
      const targets = unresolved.filter(i => rows[i]!.depthRange === candidate.depthRange);
      if (targets.length === 0) continue;
      const values = await sample(
        candidate,
        targets.map(i => rows[i]!),
      );
      targets.forEach((i, k) => {
        const value = values[k];
        if (value === null || value === undefined) return;
        const rank = periodRank(candidate, rows[i]!.date);
        const current = best.get(i);
        // Strictly better only: on a tie the earlier candidate, the oldest, stays
        if (!current || rank < current.rank) best.set(i, { value, candidate, rank });
      });
    }
    for (const [i, { value, candidate }] of best) {
      chosen.set(i, { value, rasterLayerId: candidate.rasterLayerId });
    }
    unresolved = unresolved.filter(i => !best.has(i));
  }
  return chosen;
}

interface OpenedRaster {
  image: GeoTIFFImage;
  grid: PixelGrid;
  crs: string;
}

/**
 * Reads Raster Layers for one batch of rows: each File is opened once and closed by close(). Opened
 * again for every batch, so a long sampling never outlives a presigned URL.
 */
class BatchReader {
  private readonly files = new Map<string, Promise<OpenedRaster>>();
  private readonly tiffs: GeoTIFF[] = [];

  private open(filePath: string, wkt: string | null): Promise<OpenedRaster> {
    let opened = this.files.get(filePath);
    if (!opened) {
      opened = (async () => {
        const tiff = await openTiff(filePath, URL_LIFETIME_S);
        this.tiffs.push(tiff);
        const image = await tiff.getImage(0);
        return { image, grid: gridFromImage(image), crs: await resolveCrs(filePath, wkt, image) };
      })();
      this.files.set(filePath, opened);
    }
    return opened;
  }

  /**
   * A point takes the pixel that holds it. A polygon takes the mean of the valid pixels it touches
   * (any overlap of positive area, as AllTouchedSweep defines it), so one smaller than a pixel takes
   * the pixel it lies in. A no-data pixel, or a polygon with no valid pixel, gives null.
   */
  sample: ReferenceSampler = async (candidate, rows) => {
    const { image, grid, crs } = await this.open(candidate.filePath, candidate.wkt);
    const sampleIndex = candidate.band - 1;
    // raster_layers.nodata_value is an int column, so the File's own marker is honoured too (as /soil-data does)
    const isNodata = nodataPredicate([candidate.nodata, nodataFromImage(image)], isFloat32Sample(image, sampleIndex));
    const read = async (window: [number, number, number, number]) =>
      (await image.readRasters({ window, samples: [sampleIndex] }))[0] as ArrayLike<number>;
    const limit = pLimit(READ_CONCURRENCY);
    const values: (number | null)[] = new Array(rows.length).fill(null);

    // Points: located on the grid, then read by the block they fall in, one window per block
    const points = rows.flatMap((row, i) => (row.geometry.type === 'Point' ? [i] : []));
    if (points.length > 0) {
      const lonLat = points.map(i => (rows[i]!.geometry as Point).coordinates.slice(0, 2) as [number, number]);
      const native = isWgs84(crs) ? lonLat : await GdalCLI.transformPoints(WGS84, lonLat, crs);
      const blockWidth = image.getTileWidth();
      const blockHeight = image.getTileHeight();
      const blocks = new Map<string, { i: number; row: number; col: number }[]>();
      native.forEach(([x, y], k) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const col = Math.floor((x - grid.originX) / grid.resX);
        const row = Math.floor((y - grid.originY) / grid.resY);
        if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return;
        const key = `${Math.floor(row / blockHeight)}:${Math.floor(col / blockWidth)}`;
        const block = blocks.get(key);
        const pixel = { i: points[k]!, row, col };
        if (block) block.push(pixel);
        else blocks.set(key, [pixel]);
      });
      await Promise.all(
        [...blocks.values()].map(pixels =>
          limit(async () => {
            const rowFirst = Math.min(...pixels.map(p => p.row));
            const rowLast = Math.max(...pixels.map(p => p.row));
            const colFirst = Math.min(...pixels.map(p => p.col));
            const colLast = Math.max(...pixels.map(p => p.col));
            const width = colLast - colFirst + 1;
            const data = await read([colFirst, rowFirst, colLast + 1, rowLast + 1]);
            for (const { i, row, col } of pixels) {
              const value = data[(row - rowFirst) * width + (col - colFirst)];
              if (value !== undefined && !isNodata(value)) values[i] = value;
            }
          }),
        ),
      );
    }

    // Polygons: reprojected together, then swept one by one
    const polygons = rows.flatMap((row, i) => (row.geometry.type === 'Point' ? [] : [i]));
    if (polygons.length > 0) {
      const native = await polygonSetsInCrs(
        polygons.map(i => aoiPolygons(rows[i]!.geometry as Polygon | MultiPolygon)),
        crs,
      );
      await Promise.all(
        polygons.map((i, k) =>
          limit(async () => {
            const pixels = await collectTouchedPixels({
              sweep: new AllTouchedSweep(toPixelSpace(native[k]!, grid)),
              grid,
              readWindow: read,
              isNodata,
              max: MAX_POLYGON_PIXELS,
            });
            if (pixels.length > 0) values[i] = pixels.reduce((sum, p) => sum + p.value, 0) / pixels.length;
          }),
        ),
      );
    }
    return values;
  };

  async close(): Promise<void> {
    for (const tiff of this.tiffs) {
      try {
        await tiff.close();
      } catch {
        // ignore close errors
      }
    }
  }
}

interface RawRow {
  record_id: number | string;
  geometry: string;
  min_depth: number | null;
  max_depth: number | null;
  sampling_date: string | null;
}

/**
 * Samples the Reference values the File's conversions need (referenceValueNeeds) from the Raster
 * Layers findReferenceCandidates gives, for every row with a geometry, and writes them to the File's
 * reference table, which is created again (empty) first, needed or not: the cleaning query joins it
 * whenever the mapping needs a Reference value.
 *
 * Every row is sampled, including rows whose File value exists: whether the File's own value passes
 * cleaning depends on cleaning settings that can change without staging the File again.
 *
 * A Raster Layer that can't be read (File missing, unsupported grid, CRS GDAL can't reach) is logged
 * and skipped, as if it had no value anywhere, so the next map down the order is used.
 */
export async function sampleReferenceValues(
  em: EntityManager,
  fileId: string,
  config: DataCleaningConfig,
  onProgress?: ProgressCallback,
): Promise<void> {
  await createReferenceTable(em, fileId);
  const { codes } = referenceValueNeeds(config);
  if (codes.length === 0) return;
  const candidates = await findReferenceCandidates(em, fileId, codes);
  if (candidates.length === 0) return;

  const schema = process.env.POSTGRES_SCHEMA;
  const table = `${schema}.${getRawTableName(fileId)}`;
  const { minDepth, maxDepth } = cleanedDepthsSql(config);
  const [{ total }]: [{ total: number }] = await em.query(`SELECT COUNT(*)::int AS total FROM ${table} WHERE geometry IS NOT NULL`);
  const describe = (done: number) =>
    `Sampling reference values from maps: ${done.toLocaleString('en')} of ${total.toLocaleString('en')} rows`;

  // A Raster Layer that failed once is skipped for the rest of the File, and logged once
  const broken = new Set<string>();
  let afterId: number | null = null;
  let done = 0;
  await onProgress?.(0, describe(0));

  while (true) {
    const raw: RawRow[] = await em.query(
      `SELECT raw.record_id, ST_AsGeoJSON(raw.geometry, 9) AS geometry,
              ${minDepth} AS min_depth, ${maxDepth} AS max_depth, ${samplingDateSql(config)} AS sampling_date
       FROM ${table} raw
       WHERE raw.geometry IS NOT NULL ${afterId === null ? '' : 'AND raw.record_id > $2'}
       ORDER BY raw.record_id
       LIMIT $1`,
      afterId === null ? [BATCH_ROWS] : [BATCH_ROWS, afterId],
    );
    if (raw.length === 0) break;
    afterId = Number(raw[raw.length - 1]!.record_id);

    const rows: SamplingRow[] = [];
    for (const row of raw) {
      const geometry = JSON.parse(row.geometry) as { type: string };
      // Only what the cleaning keeps: any other geometry is deleted as mixed_data_type
      if (geometry.type !== 'Point' && geometry.type !== 'Polygon' && geometry.type !== 'MultiPolygon') continue;
      rows.push({
        recordId: Number(row.record_id),
        geometry: geometry as SamplingRow['geometry'],
        depthRange: standardDepthRangeOf(row.min_depth, row.max_depth),
        date: dateSpan(row.sampling_date),
      });
    }

    const reader = new BatchReader();
    try {
      const sample: ReferenceSampler = async (candidate, targets) => {
        if (broken.has(candidate.rasterLayerId)) return targets.map(() => null);
        try {
          return await reader.sample(candidate, targets);
        } catch (error) {
          broken.add(candidate.rasterLayerId);
          log.warn('Raster Layer could not be sampled for Reference values; skipping it', {
            fileId,
            rasterLayerId: candidate.rasterLayerId,
            filePath: candidate.filePath,
            error: getErrorMessage(error),
          });
          return targets.map(() => null);
        }
      };
      for (const code of codes) {
        const chosen = await chooseReferenceValues(
          rows,
          candidates.filter(c => c.soilPropertyCode === code),
          sample,
        );
        const values: SampledReferenceValue[] = [...chosen.entries()].map(([i, { value, rasterLayerId }]) => ({
          recordId: rows[i]!.recordId,
          value,
          rasterLayerId,
        }));
        await insertReferenceValues(em, fileId, code, values);
      }
    } finally {
      await reader.close();
    }

    done += raw.length;
    await onProgress?.(total > 0 ? Math.min(99, Math.round((100 * done) / total)) : 99, describe(done));
  }
}
