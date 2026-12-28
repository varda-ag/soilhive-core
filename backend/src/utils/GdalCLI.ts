import { spawn } from 'child_process';
import { getErrorMessage } from './error';
import { log } from './logger';

/**
 * Receives the percentage markers of a GDAL progress bar as they stream in.
 *
 * The percentage is per progress bar, not per run: `gdalwarp` prints one bar per source file,
 * so a multi-source run reports 0→100 once per source and the value can go down. Nothing is
 * synthesized — the callback may fire zero times (see `ogr2ogr` below), and completion is
 * signalled by the returned promise, not by a final 100.
 *
 * Awaited, so a slow callback is applied in order and has finished before the run resolves.
 * A rejection is logged and swallowed: expensive conversion work is never failed because
 * progress reporting broke.
 */
export type GdalProgressCallback = (percent: number) => void | Promise<void>;

export interface OgrInfoField {
  name: string;
  type: string;
}

export interface OgrInfoLayer {
  name: string;
  geometry: string;
  geomColumn: string | null;
  fields: OgrInfoField[];
  featureCount: number | null;
  epsg: number | undefined;
  extent: [minX: number, minY: number, maxX: number, maxY: number] | null; // In the layer's own CRS
}

export interface OgrInfoResult {
  driver: string;
  layers: OgrInfoLayer[];
}

export interface OgrSampleFeature {
  properties: Record<string, unknown>;
  geometry: unknown; // GeoJSON, null when the layer has none
}

export interface GdalInfoBand {
  band?: number;
  block?: [number, number];
  type?: string;
  min?: number;
  max?: number;
  overviews?: Array<{ size: [number, number] }>;
  noDataValue?: number;
  description?: string; // Set only when the file names the band
  unit?: string; // The band's unit type, set only when the file gives one
  metadata?: Record<string, Record<string, string> | undefined>; // By domain; the default domain is ''
  // Class names, the value being the position. GeoTIFF keeps them only in a .aux.xml sidecar.
  categories?: string[];
  rat?: GdalRasterAttributeTable;
}

/** A band's raster attribute table, as gdalinfo -json reports it. */
export interface GdalRasterAttributeTable {
  tableType?: string;
  // Set on a table whose rows are evenly spaced value bins
  row0Min?: number;
  binSize?: number;
  // `type`: 0 integer, 1 real, 2 string. `usage`: 0 generic, 2 name, 3 min, 4 max, 5 min-max, ...
  fieldDefn: Array<{ index: number; name: string; type: number; usage: number }>;
  row: Array<{ index: number; f: Array<string | number> }>;
}

export interface GdalInfoOutput {
  driverShortName?: string;
  geoTransform?: number[];
  size?: [number, number];
  bands?: GdalInfoBand[];
  metadata?: {
    IMAGE_STRUCTURE?: { LAYOUT?: string; COMPRESSION?: string };
    SUBDATASETS?: Record<string, string>;
    [key: string]: Record<string, string> | undefined;
  };
  coordinateSystem?: { wkt?: string };
  // In the raster's own CRS; pixel coordinates when it has no geoTransform
  cornerCoordinates?: Partial<Record<'upperLeft' | 'upperRight' | 'lowerRight' | 'lowerLeft', [number, number]>>;
  wgs84Extent?: { type: string; coordinates: number[][][] };
  rat?: GdalRasterAttributeTable;
}

// Enough to get past a few empty geometries at the top of a CSV
const CSV_PROBE_ROWS = 10;

/** An EPSG:4326 extent. west > east when it crosses the antimeridian. */
export type Envelope = [west: number, south: number, east: number, north: number];

export class GdalCLI {
  /**
   * With `stats`, every pixel is read to fill each band's STATISTICS_* metadata, which GDAL also caches
   * in a `.aux.xml` sidecar next to the file. An all-nodata band still exits 0, with VALID_PERCENT 0.
   */
  static async gdalinfo(filePath: string, { stats = false }: { stats?: boolean } = {}): Promise<GdalInfoOutput> {
    const stdout = await GdalCLI.run('gdalinfo', ['-json', ...(stats ? ['-stats'] : []), filePath]);
    return JSON.parse(stdout) as GdalInfoOutput;
  }

  static async ogrinfo(filePath: string, openOptions: string[] = []): Promise<OgrInfoResult> {
    const ooArgs = openOptions.flatMap(o => ['-oo', o]);
    const stdout = await GdalCLI.run('ogrinfo', ['-al', '-so', '-json', ...ooArgs, filePath]);
    return GdalCLI.parseOgrInfo(stdout);
  }

  /**
   * GEOM_POSSIBLE_NAMES=* makes every CSV column a geometry field, and the extent then parses every value
   * of each: minutes on a large file. So a few rows are read first to find the one column holding geometry.
   */
  static async ogrinfoCsv(filePath: string): Promise<OgrInfoResult> {
    const probe = await GdalCLI.run('ogrinfo', [
      '-al',
      '-json',
      '-features',
      '-limit',
      String(CSV_PROBE_ROWS),
      '-nocount',
      '-noextent',
      '-oo',
      'GEOM_POSSIBLE_NAMES=*',
      filePath,
    ]);
    const { result, geomColumn } = GdalCLI.parseCsvProbe(probe);
    if (!geomColumn) return result;

    const { driver, layers } = await GdalCLI.ogrinfo(filePath, [`GEOM_POSSIBLE_NAMES=${geomColumn}`]);
    // A column named WKT comes back as an unnamed geometry field
    return { driver, layers: layers.map(l => ({ ...l, geomColumn: l.geomColumn ?? geomColumn })) };
  }

  /** The first `limit` features of one layer. Stops reading there, so the time does not grow with the file. */
  static async sampleFeatures(filePath: string, layerName: string, limit: number, openOptions: string[] = []): Promise<OgrSampleFeature[]> {
    const ooArgs = openOptions.flatMap(o => ['-oo', o]);
    const stdout = await GdalCLI.run('ogrinfo', [
      '-json',
      '-features',
      '-limit',
      String(limit),
      '-nocount',
      '-noextent',
      ...ooArgs,
      filePath,
      layerName,
    ]);
    const features: any[] = JSON.parse(stdout).layers?.[0]?.features ?? [];
    return features.map(f => ({ properties: f.properties ?? {}, geometry: f.geometry ?? null }));
  }

  /**
   * `ogr2ogr` prints no progress bar unless asked, so `-progress` is added here when — and only
   * when — a callback is given, to keep the two from drifting apart.
   *
   * The flag is not enough on its own: GDAL turns progress off for sources without a fast feature
   * count, warning `Progress turned off as fast feature count is not available` on stderr and
   * emitting no bar at all. CSV and XLSX sources fall in that group, so the callback never fires
   * for them; GeoJSON and GPKG sources do report.
   *
   * `env` is added to the app's own environment. A secret goes there: a failed command's arguments are logged.
   */
  static async ogr2ogr(args: string[], onProgress?: GdalProgressCallback, env?: NodeJS.ProcessEnv): Promise<void> {
    await GdalCLI.run('ogr2ogr', onProgress ? ['-progress', ...args] : args, onProgress, undefined, env);
  }

  static async warp(src: string, dst: string, args: string[], onProgress?: GdalProgressCallback): Promise<void> {
    await GdalCLI.run('gdalwarp', [...args, src, dst], onProgress);
  }

  static async translate(src: string, dst: string, args: string[], onProgress?: GdalProgressCallback): Promise<void> {
    await GdalCLI.run('gdal_translate', [...args, src, dst], onProgress);
  }

  /**
   * Computes a raster's footprint as a vector geometry, natively in GDAL.
   * Writing to `/vsistdout/` (GDAL's stdout VSI) rather than a real file lets the caller read the
   * result straight from this call's return value instead of managing another temp file; `-q` is
   * required whenever doing that, to keep GDAL's own progress bar out of the same stream.
   */
  static async footprint(src: string, dst: string, args: string[]): Promise<string> {
    return GdalCLI.run('gdal_footprint', [...args, src, dst]);
  }

  /**
   * Edits a raster's metadata in place with `gdal_edit.py` — used here to set per-band
   * Scale/Offset on a VRT so reads apply a unit conversion without rewriting pixel data.
   */
  static async editInPlace(filePath: string, args: string[]): Promise<void> {
    await GdalCLI.run('gdal_edit.py', [...args, filePath]);
  }

  /**
   * Writes one band computed by `gdal_calc.py` from one band of `filePath`, read as `A`, and from the
   * `inputs` after it, read as `B`, `C` and so on (each the same size as `filePath`). `calc` is a
   * numpy expression (see utils/conversionFormula numpyCalcExpression). gdal_calc writes `noData`
   * wherever any input is no data, for the inputs that declare a no-data value.
   */
  static async calc(
    filePath: string,
    outFilePath: string,
    {
      band,
      calc,
      noData,
      type = 'Float32',
      creationOptions = [],
      inputs = [],
    }: {
      band: number;
      calc: string;
      noData: number;
      type?: string;
      creationOptions?: string[];
      inputs?: Array<{ path: string; band: number }>;
    },
  ): Promise<void> {
    if (inputs.length > 25) throw new Error(`gdal_calc takes at most 26 inputs, got ${inputs.length + 1}`);
    const inputArgs = inputs.flatMap(({ path, band: inputBand }, index) => {
      const letter = GdalCLI.calcInputLetter(index + 1);
      return [`-${letter}`, path, `--${letter}_band=${inputBand}`];
    });
    await GdalCLI.run('gdal_calc.py', [
      '-A',
      filePath,
      `--A_band=${band}`,
      ...inputArgs,
      `--calc=${calc}`,
      `--type=${type}`,
      `--NoDataValue=${noData}`,
      `--outfile=${outFilePath}`,
      ...creationOptions.flatMap(option => [`--co=${option}`]),
      '--overwrite',
      '--quiet',
    ]);
  }

  /**
   * Warns at startup when gdal_calc.py cannot run, since only the raster bands that need it fail then.
   * gdal_calc.py imports numpy before it reads its arguments, so `--help` fails when the Python its
   * shebang names cannot load numpy.
   */
  static async warnIfCalcUnavailable(): Promise<void> {
    try {
      await GdalCLI.run('gdal_calc.py', ['--help']);
    } catch (error) {
      log.warn('gdal_calc.py cannot run: raster bands with a conversion formula or factor will fail to load', {
        error: getErrorMessage(error),
      });
    }
  }

  static calcInputLetter(index: number): string {
    return String.fromCharCode('A'.charCodeAt(0) + index);
  }

  /** Builds a VRT; with `-separate`, each source becomes one band, in the order given. */
  static async buildVrt(dst: string, sources: string[], args: string[]): Promise<void> {
    await GdalCLI.run('gdalbuildvrt', [...args, dst, ...sources]);
  }

  /**
   * Transforms points from `srcSrs` to `dstSrs` (each an EPSG code like `EPSG:3857`, or a WKT
   * string as returned by gdalinfo's `coordinateSystem.wkt`) in one process rather than one per
   * point — the caller batches everything it needs transformed into a single call. `dstSrs`
   * defaults to EPSG:4326, the CRS footprints/bboxes are always stored in.
   *
   * A point PROJ can't transform (in a gap of an interrupted projection, or off the globe) comes
   * back as [NaN, NaN]: gdaltransform prints `transformation failed.` in its place and still exits
   * 0, so only a failure of the run itself rejects.
   */
  static async transformPoints(srcSrs: string, points: [number, number][], dstSrs: string = 'EPSG:4326'): Promise<[number, number][]> {
    if (points.length === 0) return [];
    const stdin = points.map(([x, y]) => `${x} ${y}`).join('\n') + '\n';
    const stdout = await GdalCLI.run('gdaltransform', ['-s_srs', srcSrs, '-t_srs', dstSrs], undefined, stdin);
    const lines = stdout
      .trim()
      .split('\n')
      .filter(line => line.trim().length > 0);
    if (lines.length !== points.length) {
      throw new Error(`gdaltransform returned ${lines.length} point(s) for ${points.length} input(s)`);
    }
    return lines.map(line => {
      const [x, y] = line.trim().split(/\s+/).map(Number);
      return [x!, y!];
    });
  }

  private static async run(
    cmd: string,
    args: string[],
    onProgress?: GdalProgressCallback,
    stdin?: string,
    env?: NodeJS.ProcessEnv,
  ): Promise<string> {
    const proc = spawn(cmd, args, { env: { ...process.env, ...env } });
    if (stdin !== undefined) {
      proc.stdin.end(stdin);
    }
    let stdout = '';
    let stderr = '';
    proc.stderr.on('data', chunk => {
      stderr += chunk;
    });

    // Resolves rather than rejects so that a spawn error raised while stdout is still being
    // drained does not surface as an unhandled rejection before it is awaited below.
    const exit = new Promise<{ code: number | null; error?: Error }>(resolve => {
      proc.on('close', code => resolve({ code }));
      proc.on('error', error => resolve({ code: null, error }));
    });

    // Iterating (rather than listening for 'data') lets each onProgress call be awaited before
    // the next chunk is parsed, and makes the loop finish before run() resolves — so the last
    // reported percentage has been applied by the time the caller's await returns. The bar is a
    // few dozen bytes, far below the pipe buffer, so pausing the read never stalls GDAL.
    let buffer = '';
    let last: number | null = null;
    try {
      for await (const chunk of proc.stdout) {
        const text = String(chunk);
        stdout += text;
        if (!onProgress) continue;

        const parsed = GdalCLI.parseProgress(buffer + text, last);
        buffer = parsed.rest;
        last = parsed.last;
        for (const percent of parsed.percentages) {
          try {
            await onProgress(percent);
          } catch (err) {
            log.warn('GDAL progress callback failed', { cmd, percent, error: getErrorMessage(err) });
          }
        }
      }
    } catch {
      // Stream failures are reported through the exit result below.
    }

    const { code, error } = await exit;
    if (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(`GDAL_NOT_INSTALLED: ${cmd} not found on this server`);
      }
      throw new Error(`Failed to run ${cmd}: ${getErrorMessage(error)}`);
    }
    if (code !== 0) {
      // The unredacted output is kept in the server logs
      log.warn('GDAL command failed', { cmd, args, code, stderr: stderr.trim() });
      throw new Error(`${cmd} failed (exit ${code}): ${GdalCLI.redactPaths(stderr.trim())}`);
    }
    return stdout;
  }

  private static redactPaths(text: string): string {
    // Removes the directory part
    return text.replace(/(?:\/[^\s'"/]+)+\/(?=[^\s'"/])/g, '');
  }

  /**
   * Extracts the percentage markers of a GDAL progress bar (`0...10...20...100 - done.`) from
   * streamed stdout. Only the numbers are reported — the dots in between are 2.5% ticks that carry
   * no value of their own — so a complete bar yields 0, 10, … 100.
   *
   * GDAL flushes after every tick, but chunks still coalesce arbitrarily (`"...10...20...30"`) and
   * can end mid-number, so a trailing digit run is returned in `rest` and re-parsed with the next
   * chunk: a chunk ending in `10` may be a complete marker or a truncated `100`.
   *
   * Acceptance is sequence-locked — `0` starts a bar (or restarts it, since gdalwarp prints one bar
   * per source file) and afterwards only `last + 10` is accepted. The same stream carries preamble
   * text whose digits would otherwise read as percentages: `Input file size is 100, 100`,
   * `Creating output file that is 5984P x 3008L.`, `Processing tile_10.tif [1/2] : `.
   */
  private static parseProgress(buffer: string, last: number | null): { percentages: number[]; rest: string; last: number | null } {
    const percentages: number[] = [];
    let current = last;
    const digits = /\d+/g;
    let match: RegExpExecArray | null;

    while ((match = digits.exec(buffer)) !== null) {
      if (match.index + match[0].length === buffer.length) {
        return { percentages, rest: buffer.slice(match.index), last: current };
      }
      const value = Number(match[0]);
      if (value === 0 || value === (current === null ? 0 : current + 10)) {
        percentages.push(value);
        current = value;
      }
    }

    return { percentages, rest: '', last: current };
  }

  private static parseOgrInfo(json: string): OgrInfoResult {
    const parsed = JSON.parse(json);
    const driver = (parsed.driverShortName as string) ?? '';
    const layers: OgrInfoLayer[] = ((parsed.layers ?? []) as any[]).map(l => ({
      name: l.name as string,
      geometry: GdalCLI.extractGeomType(l),
      geomColumn: GdalCLI.extractGeomColumn(l),
      fields: ((l.fields ?? []) as any[]).map(f => ({
        name: f.name as string,
        type: f.type as string,
      })),
      featureCount: (l.featureCount as number | null) ?? null,
      epsg: GdalCLI.extractEpsg((l.geometryFields as any[])?.[0]?.coordinateSystem?.projjson),
      // Same field extractGeomType picks: the first one with an extent
      extent: ((l.geometryFields as any[]) ?? []).find(g => g.extent)?.extent ?? null,
    }));
    return { driver, layers };
  }

  /** The probe's result, and the first column whose value parses as a geometry in any probed row. */
  private static parseCsvProbe(json: string): { result: OgrInfoResult; geomColumn: string | null } {
    const result = GdalCLI.parseOgrInfo(json);
    const raw = JSON.parse(json).layers?.[0];
    const layer = result.layers[0];
    if (!raw || !layer) return { result, geomColumn: null };

    const features: any[] = raw.features ?? [];
    // Exact below the limit, otherwise unknown
    layer.featureCount = features.length < CSV_PROBE_ROWS ? features.length : null;

    const geomFields: any[] = raw.geometryFields ?? [];
    // One geometry field is reported as `geometry`, several as `geometries`
    const index = geomFields.findIndex((_, i) => features.some(f => (f.geometries ?? [f.geometry])[i]));
    if (index < 0) return { result, geomColumn: null };

    // An unnamed geometry field takes its attribute field's name, as in extractGeomColumn
    const fields: any[] = raw.fields ?? [];
    const name = geomFields[index].name || (fields.length === geomFields.length ? fields[index]?.name : null);
    return { result, geomColumn: name || null };
  }

  private static extractEpsg(srs: any): number | undefined {
    if (!srs?.id) return undefined;
    const entries: any[] = Array.isArray(srs.id) ? srs.id : [srs.id];
    const epsg = entries.find(e => e.authority === 'EPSG');
    return epsg ? Number(epsg.code) : undefined;
  }

  /**
   * The envelope of points spread across one connected area, in EPSG:4326. Its longitude span is
   * the circle minus the widest stretch of longitude no point falls in, so an area straddling the
   * antimeridian (Alaska, Fiji) comes out with west > east, as RFC 7946 spells such a bbox, rather
   * than as the min/max envelope covering every other longitude on the globe instead.
   */
  static lonLatEnvelope(points: [number, number][]): Envelope {
    const lons = [...new Set(points.map(([lon]) => lon))].sort((a, b) => a - b);
    const lats = points.map(([, lat]) => lat);
    const south = Math.min(...lats);
    const north = Math.max(...lats);
    // The stretch from the easternmost longitude round to the westernmost, across ±180°
    let widestGap = lons[0]! + 360 - lons[lons.length - 1]!;
    let west = lons[0]!;
    let east = lons[lons.length - 1]!;
    for (let i = 1; i < lons.length; i++) {
      const gap = lons[i]! - lons[i - 1]!;
      if (gap > widestGap) {
        widestGap = gap;
        west = lons[i]!;
        east = lons[i - 1]!;
      }
    }
    // ±180 is one meridian, which PROJ may spell either way: an area whose east edge lies on it and
    // comes back as -180 (or west edge as 180) would otherwise cross the antimeridian with nothing
    // on the far side, as a zero-width half.
    if (west !== east) {
      if (east === -180) east = 180;
      if (west === 180) west = -180;
    }
    return [west, south, east, north];
  }

  /**
   * The narrowest envelope covering every one of `envelopes` (at least one). Their longitude spans
   * are joined round the circle, so the result crosses the antimeridian whenever that is narrower,
   * even if none of them crosses it on its own (the US and Guam).
   */
  static envelopeUnion(envelopes: Envelope[]): Envelope {
    // Each span cut at ±180°, so every piece runs west to east within it
    const pieces: [number, number][] = [];
    for (const [west, , east] of envelopes) {
      if ((west > east ? east + 360 - west : east - west) >= 360) pieces.push([-180, 180]);
      else if (west > east) pieces.push([west, 180], [-180, east]);
      else pieces.push([west, east]);
    }
    pieces.sort((a, b) => a[0] - b[0]);
    const covered: [number, number][] = [];
    for (const [start, end] of pieces) {
      const last = covered[covered.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else covered.push([start, end]);
    }
    // As in lonLatEnvelope: the widest stretch no span covers, the one across ±180° first
    let widestGap = covered[0]![0] + 360 - covered[covered.length - 1]![1];
    let west = covered[0]![0];
    let east = covered[covered.length - 1]![1];
    for (let i = 1; i < covered.length; i++) {
      const gap = covered[i]![0] - covered[i - 1]![1];
      if (gap > widestGap) {
        widestGap = gap;
        west = covered[i]![0];
        east = covered[i - 1]![1];
      }
    }
    if (west !== east) {
      if (east === -180) east = 180;
      if (west === 180) west = -180;
    }
    const south = Math.min(...envelopes.map(([, s]) => s));
    const north = Math.max(...envelopes.map(([, , , n]) => n));
    return [west, south, east, north];
  }

  // The CRS's own EPSG code is a depth-1 ID["EPSG", n] (a direct child of the outer PROJCRS[/
  // GEOGCRS[). A custom/unregistered projection has no depth-1 ID at all
  static extractEpsgFromWkt(wkt?: string): number | undefined {
    if (!wkt) return undefined;
    let depth = 0;
    let topLevelEpsg: number | undefined;
    for (let i = 0; i < wkt.length; i++) {
      const ch = wkt[i];
      if (ch === '[') depth++;
      else if (ch === ']') depth--;
      else if (depth === 1 && wkt.startsWith('ID["EPSG",', i)) {
        const match = /^ID\["EPSG",\s*(\d+)\]/.exec(wkt.slice(i));
        if (match) topLevelEpsg = Number(match[1]);
      }
    }
    return topLevelEpsg;
  }

  private static extractGeomType(layer: any): string {
    // Take type from the first geometry field with an extent
    const geomFields = layer.geometryFields as any[];
    if (!geomFields || geomFields.length === 0) return 'None';
    for (let i = 0; i < geomFields.length; i++) {
      if (geomFields[i].extent) {
        return geomFields[i].type as string;
      }
    }
    return 'None';
  }

  private static extractGeomColumn(layer: any): string | null {
    // Rationale: if a geometry field has an extent, it is likely the main geometry field.
    // If multiple geometry fields have extents, we take the first one.
    // If name is not available, we use the layer fields list but only if it has the same length as the geometry fields list.
    // This covers the case of CSV files with geometry columns detected by GDAL, where the geometry fields may not have names.
    const geomFields = layer.geometryFields as any[];
    if (!geomFields || geomFields.length === 0) return null;
    for (let i = 0; i < geomFields.length; i++) {
      if (geomFields[i].extent) {
        if (geomFields[i].name) {
          return geomFields[i].name as string;
        } else if (layer.fields && layer.fields.length === geomFields.length) {
          return layer.fields[i].name as string;
        }
      }
    }
    return null;
  }
}
