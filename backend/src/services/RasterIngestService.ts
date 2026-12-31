import fs from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { streamRasterFootprints, type FootprintProgressCallback } from '../scripts/computeRasterFootprints';
import { analyzeRasterMeta, nativeExtent, wgs84Envelope } from '../utils/raster';
import { getDataSource, getEntityManager } from '../utils/data-source';
import { log, timed } from '../utils/logger';
import { multiPolygonToWkb } from '../utils/wkb';
import { MultiPolygon } from 'geojson';
import FileService from './FileService';
import ConfigService from './ConfigService';
import { StorageModes } from '../types/enums';
import { GdalCLI, type GdalProgressCallback } from '../utils/GdalCLI';
import { JobError } from '../errors/JobError';
import type { RasterFileMetadata } from '../interfaces/File';
import {
  bindConstants,
  formulaReferences,
  hasReferences,
  linearFactor,
  numpyCalcExpression,
  parseFormula,
  type FormulaInput,
  type FormulaNode,
} from '../utils/conversionFormula';
import { findRasterReferenceCandidates, referenceOverlapRatios, type RasterReferenceCandidate } from '../data-layer/ReferenceLayers';
import { standardDepthRangeOf } from '../utils/standardDepthRange';
import { WGS84 } from '../data-layer/RasterPixels';
import { periodSpan, type DateSpan } from './ReferenceValueService';
import {
  chooseRasterReference,
  maskedValidPixels,
  validPixelCount,
  type BandGrid,
  type ChosenReference,
  type OverlapRatios,
} from './RasterReferenceService';

const SUBDIVIDE_MAX_VERTICES = 1000;

/**
 * Input for one Raster Ingest: one band of one already-uploaded COG.
 *
 * Reachable only through a Raster Load (docs/adr/0018), so the dataset and the file are
 * referenced by id. An ingest never creates either. Entities are
 * referenced by slug and resolved in SQL: the raster_layers FK needs the id while
 * variables_measured stores the slug, and passing both forms from the caller would mean two
 * parameters that must describe the same row with nothing checking that they do.
 */
export interface IngestRasterOptions {
  fileId: string;
  /** 1-based, matching GDAL and the band_number in file metadata. */
  band: number;
  datasetId: string;
  soilPropertySlug: string;
  /** Required keys: a caller must state the depth, and null is a legitimate answer. */
  minDepth: number | null;
  maxDepth: number | null;
  isCategorical: boolean;
  referencePeriodStart?: string | null;
  referencePeriodStop?: string | null;
  procedureSlug?: string | null;
  /** Free prose from the band mapping. Stored wrapped as `{"description": ...}` — docs/adr/0019. */
  description?: string | null;
  onFootprintProgress?: FootprintProgressCallback;
}

/** What a file fails to satisfy, and therefore what the conversion has to fix. */
interface FormatDeviations {
  notCog: boolean;
  /** One factor per band of the file, in band order; 1 leaves a band untouched. */
  unitFactors: number[] | null;
  /**
   * One formula per band of the file, in band order, for bands a single factor cannot convert
   * (COMPLEX conversions such as `10^x * 0.041667`); null for every other band. Null when no band
   * needs one. When set, every converted band — formula or factor — is computed by gdal_calc.
   */
  unitFormulas: (FormulaNode | null)[] | null;
  /**
   * For each band whose formula needs Reference values, by band number, the maps it may take them
   * from. Null when no band needs one. Set only along with unitFormulas.
   */
  references: Map<number, BandReferencePlan> | null;
  /** The file's grid, which the maps are put onto; set along with references. */
  grid: BandGrid | null;
}

/** The maps one band may take its Reference values from, found before any conversion starts. */
interface BandReferencePlan {
  /** By subproperty code: the candidates of that property at the band's Standard Depth Range. Never empty. */
  candidates: Map<string, RasterReferenceCandidate[]>;
  /** The band's reference period, which breaks ties between maps (see rankRasterReferences). */
  period: DateSpan | null;
  /** The error raised when no candidate of `property` has a value over the band. */
  notConvertible: (property: string) => JobError;
  /** How much of each of these maps' footprints lies within the file's extent (see referenceOverlapRatios). */
  overlapRatios: (rasterLayerIds: string[]) => Promise<OverlapRatios>;
}

/**
 * Where one band converted with Reference values took them from, and how many of its pixels had a
 * value before and after: the pixels the chosen maps had no value for, or where the formula gave
 * no result, lost theirs. Both counts come from GDAL's rounded statistics, so they are estimates.
 */
export interface BandReferenceReport {
  band: number;
  validBefore: number;
  validAfter: number;
  references: Array<{ property: string; candidate: RasterReferenceCandidate }>;
}

/** Written where a formula band's input declares no no-data value, and where its formula is undefined. */
const FORMULA_DEFAULT_NODATA = -9999;

export type RasterConversionProgressCallback = (percentage: number, description: string) => Promise<void>;

/** The unit situation of one band the caller intends to ingest. */
export interface RasterBandUnit {
  band: number;
  soilPropertySlug: string;
  standardUnit?: string | null | undefined;
  originalUnit?: string | null | undefined;
  conversionFormula?: string | null | undefined;
  /** The band's depths in cm, for `{metadata:depth}` (their difference). */
  minDepth?: number | null | undefined;
  maxDepth?: number | null | undefined;
  /** Litres of solution per kg of soil from the band's Procedure, for `{procedure:extraction_ratio}`. */
  extractionRatio?: number | null | undefined;
  /** The Procedure's extraction ratio term as written (`1:2.5`, `saturated paste`), to name it in errors. */
  extractionRatioName?: string | null | undefined;
  /** The band's reference period, to choose between maps of a Reference value it needs. */
  referencePeriodStart?: string | null | undefined;
  referencePeriodStop?: string | null | undefined;
  /**
   * Whether the band's values are class codes. Required, like the depths on an ingest: defaulting
   * it would silently pick AVERAGE resampling and interpolate classes into meaningless
   * intermediate values.
   */
  isCategorical: boolean;
}

export interface RasterFormatCheckOptions {
  fileId: string;
  /**
   * Every band the caller intends to ingest from this file. Scaling is applied to the file as a
   * whole, so all of them are needed at once to build a per-band factor list — bands absent here
   * are left at factor 1.
   */
  bands: RasterBandUnit[];
  /** Reports 0..100 across the conversion; not called when the file already conforms. */
  onProgress?: RasterConversionProgressCallback | undefined;
}

export interface RasterFormatCheckResult {
  /** The storage key to ingest from: the original when it conformed, else the converted file. */
  filePath: string;
  converted: boolean;
  /** One per band converted with Reference values; empty when there was none. */
  referenceReports: BandReferenceReport[];
}

/** Why a band's conversion cannot be applied, as the `reason` of RL_UNIT_NOT_CONVERTIBLE. */
type NotConvertibleReason = 'formula' | 'no_reference_layer' | 'area' | 'depth' | 'extraction_ratio';

const NOT_CONVERTIBLE_EXPLANATIONS: Record<NotConvertibleReason, string> = {
  formula: 'the conversion has no formula that can be applied',
  no_reference_layer:
    "it needs values of another soil property, and no published public map of it at the band's depth has values over the band",
  area: 'it needs the area of each sample, which a raster band does not have',
  depth: 'it needs the layer thickness, and the band has no depth or its depth works out to nothing',
  extraction_ratio: "it needs the procedure's extraction ratio, and the band's procedure has none that can be used",
};

/**
 * How one band's unit conversion is applied: 'none' when the formula leaves the values as they are
 * (`x`, `x * 1`, `x / 1`), so the band is not converted at all; a single multiplier where the
 * formula is one (`x * k`, `x / k`, `x * {metadata:depth} * 0.1` once the depth is known) — the fast
 * gdal_edit.py scale path; else the formula itself, through gdal_calc, with `references` the
 * Reference values it needs, if any (read from maps, see checkFileFormat).
 *
 * The band's depth and its Procedure's extraction ratio are the same for every pixel, so they are
 * put into the formula as numbers first. `{ problem }` when the formula cannot be applied: it does
 * not parse, it needs an area, or the depth or ratio it needs is missing.
 */
function bandConversion(
  formula: string,
  bandUnit: Pick<RasterBandUnit, 'minDepth' | 'maxDepth' | 'extractionRatio'>,
): 'none' | { factor: number } | { formula: FormulaNode; references: string[] } | { problem: NotConvertibleReason } {
  let tree: FormulaNode;
  try {
    tree = parseFormula(formula);
  } catch {
    return { problem: 'formula' };
  }
  const refs = formulaReferences(tree);
  if (refs.metadata.includes('area')) return { problem: 'area' };

  const { minDepth, maxDepth, extractionRatio } = bandUnit;
  const depth = minDepth != null && maxDepth != null && maxDepth > minDepth ? maxDepth - minDepth : null;
  if (refs.metadata.includes('depth') && depth === null) return { problem: 'depth' };
  if (refs.procedure.includes('extraction_ratio') && extractionRatio == null) return { problem: 'extraction_ratio' };

  const bound = hasReferences(refs)
    ? bindConstants(tree, ref => (ref.namespace === 'metadata' ? depth : ref.namespace === 'procedure' ? (extractionRatio ?? null) : null))
    : tree;
  // A part that works out to nothing for these values (a division by zero) would leave every pixel undefined
  if (!bound) return { problem: refs.procedure.length > 0 ? 'extraction_ratio' : 'depth' };
  // A Reference value differs from pixel to pixel, so no single factor can stand for it
  if (refs.soilProperties.length > 0) return { formula: bound, references: refs.soilProperties };

  const factor = linearFactor(bound);
  if (factor === 1) return 'none';
  if (factor !== null) return Number.isFinite(factor) && factor !== 0 ? { factor } : { problem: 'formula' };
  return { formula: bound, references: [] };
}

/**
 * Checks the file against the format a raster layer requires — Cloud Optimized GeoTIFF
 * and pixels already in the soil property's standard unit — and normalizes it with
 * convertRaster function when it deviates, repointing the file record at the converted output.
 */
export async function checkFileFormat(opts: RasterFormatCheckOptions): Promise<RasterFormatCheckResult> {
  const em = await getEntityManager();
  const [file] = await em.query(`SELECT file_path, "name", metadata FROM files WHERE id = $1`, [opts.fileId]);
  const filePath: string | undefined = file?.file_path;
  if (!filePath) {
    throw new Error(`File ${opts.fileId} has no file_path`);
  }
  // File has already been converted and updated in prior raster-load execution
  const alreadyUnitConverted = Boolean((file.metadata as RasterFileMetadata | null)?.unit_conversion_applied);

  const { mainFilePath } = await FileService.getMainFilePath(filePath);
  const info = await GdalCLI.gdalinfo(mainFilePath);
  const bandCount = info.bands?.length ?? 1;

  // Checked per requested band rather than just band 1: a COG's bands share a layout, but
  // gdalinfo reports blocks and overviews per band, so this is both free and stricter.
  const isCog =
    info.metadata?.IMAGE_STRUCTURE?.LAYOUT === 'COG' ||
    opts.bands.every(({ band }) => {
      const bandInfo = info.bands?.[band - 1];
      return (bandInfo?.block?.[0] ?? 0) >= 256 && (bandInfo?.block?.[1] ?? 0) >= 256 && (bandInfo?.overviews?.length ?? 0) > 0;
    });

  // One factor per band of the file, in band order. Bands the caller did not mention keep 1 and
  // pass through untouched — the factor list must be complete because a partial one would be
  // broadcast across every band.
  const unitFactors = new Array<number>(bandCount).fill(1);
  const unitFormulas = new Array<FormulaNode | null>(bandCount).fill(null);
  const referenceBands: Array<{ bandUnit: RasterBandUnit; codes: string[] }> = [];
  let anyScaling = false;
  let anyFormula = false;
  for (const bandUnit of opts.bands) {
    const { standardUnit, originalUnit, conversionFormula, band } = bandUnit;
    if (!standardUnit || !originalUnit || originalUnit === standardUnit) continue;

    const conversion: ReturnType<typeof bandConversion> = conversionFormula?.trim()
      ? bandConversion(conversionFormula, bandUnit)
      : { problem: 'formula' };
    if (typeof conversion === 'object' && 'problem' in conversion) {
      // No formula, or one a raster cannot apply to this band; converting anyway would silently
      // produce wrong values, so this stays a hard failure, raised before any conversion starts.
      throw notConvertible(file.name, bandUnit, conversion.problem);
    }
    // A factor of 1 converts nothing: the band is left out of the conversion entirely, so a file
    // whose bands are all like it is not rewritten for units.
    if (conversion === 'none' || band < 1 || band > bandCount) continue;
    if ('formula' in conversion) {
      unitFormulas[band - 1] = conversion.formula;
      anyFormula = true;
      if (conversion.references.length > 0) referenceBands.push({ bandUnit, codes: conversion.references });
    } else {
      unitFactors[band - 1] = conversion.factor;
      anyScaling = true;
    }
  }

  const convertUnits = (anyScaling || anyFormula) && !alreadyUnitConverted;
  // Found before anything is downloaded or written, so a band no map can serve fails the load early
  const referencePlans =
    convertUnits && referenceBands.length > 0 ? await planReferences(em, file.name, filePath, info, referenceBands) : null;
  const deviations: FormatDeviations = {
    notCog: !isCog,
    unitFactors: convertUnits ? unitFactors : null,
    unitFormulas: convertUnits && anyFormula ? unitFormulas : null,
    references: referencePlans?.plans ?? null,
    grid: referencePlans?.grid ?? null,
  };
  if (!deviations.notCog && deviations.unitFactors === null) {
    return { filePath, converted: false, referenceReports: [] };
  }

  const converted = await convertRasterFile(em, opts, filePath, file.name, deviations);
  return { filePath: converted.filePath, converted: true, referenceReports: converted.referenceReports };
}

/** RL_UNIT_NOT_CONVERTIBLE for one band: why its conversion can't be applied, in `reason` and `explanation`. */
function notConvertible(fileName: string, bandUnit: RasterBandUnit, reason: NotConvertibleReason, referenceProperty?: string): JobError {
  return new JobError('RL_UNIT_NOT_CONVERTIBLE', {
    band: bandUnit.band,
    file_name: fileName,
    soil_property: bandUnit.soilPropertySlug,
    original_unit: bandUnit.originalUnit ?? 'none',
    standard_unit: bandUnit.standardUnit ?? 'none',
    formula: bandUnit.conversionFormula?.trim() || 'none',
    reason,
    explanation: referenceProperty
      ? `it needs values of ${referenceProperty}, and no published public map of ${referenceProperty} at the band's depth has values over the band`
      : NOT_CONVERTIBLE_EXPLANATIONS[reason],
    ...(reason === 'extraction_ratio' && { extraction_ratio: bandUnit.extractionRatioName ?? 'none' }),
    ...(referenceProperty && { reference_property: referenceProperty }),
  });
}

/**
 * The maps each band whose formula needs Reference values may take them from (docs/adr/0093), and
 * the file's grid they will be put onto. A map qualifies when findRasterReferenceCandidates finds it
 * over the file's extent and its Standard Depth Range is the band's (a band with no depth takes
 * only maps with no depth). Which one is used is decided during the conversion, where the pixels
 * can be counted (see RasterReferenceService). A band with no candidate for one of its properties
 * fails the load here.
 */
async function planReferences(
  em: Awaited<ReturnType<typeof import('../utils/data-source').getEntityManager>>,
  fileName: string,
  filePath: string,
  info: Awaited<ReturnType<typeof GdalCLI.gdalinfo>>,
  referenceBands: Array<{ bandUnit: RasterBandUnit; codes: string[] }>,
): Promise<{ plans: Map<number, BandReferencePlan>; grid: BandGrid }> {
  const extent = nativeExtent(info);
  const [width, height] = info.size ?? [0, 0];
  const crs = info.coordinateSystem?.wkt;
  if (!crs) log.warn('Raster has no CRS; reading the maps of its Reference values as EPSG:4326', { filePath });
  const grid: BandGrid = {
    crs: crs || WGS84,
    extent,
    width,
    height,
    // Every band of a file has the same resolution
    resolutionM: (await analyzeRasterMeta(filePath, 1)).resolution,
  };

  const codes = [...new Set(referenceBands.flatMap(({ codes }) => codes))].sort();
  const envelope = await wgs84Envelope(info, ...extent);
  const candidates = await findRasterReferenceCandidates(em, envelope, codes);
  const overlapRatios = (rasterLayerIds: string[]) => referenceOverlapRatios(em, envelope, rasterLayerIds);

  const plans = new Map<number, BandReferencePlan>();
  for (const { bandUnit, codes: bandCodes } of referenceBands) {
    const depthRange = standardDepthRangeOf(bandUnit.minDepth ?? null, bandUnit.maxDepth ?? null);
    const byProperty = new Map<string, RasterReferenceCandidate[]>();
    for (const code of bandCodes) {
      const matching = candidates.filter(c => c.soilPropertyCode === code && c.depthRange === depthRange);
      if (matching.length === 0) throw notConvertible(fileName, bandUnit, 'no_reference_layer', code);
      byProperty.set(code, matching);
    }
    plans.set(bandUnit.band, {
      candidates: byProperty,
      period: periodSpan(bandUnit.referencePeriodStart ?? null, bandUnit.referencePeriodStop ?? null),
      notConvertible: code => notConvertible(fileName, bandUnit, 'no_reference_layer', code),
      overlapRatios,
    });
  }
  return { plans, grid };
}

/**
 * Normalizes a file and repoints its record at the result.
 *
 * The script needs a real local file (it stats its input), so in S3 mode the object is pulled down
 * first and the output pushed back up. The converted key is derived deterministically from the
 * original, which keeps it beside its source and makes a repeated conversion overwrite rather than
 * accumulate. The source file is left in place: it is the only copy of the unnormalized data.
 */
async function convertRasterFile(
  em: Awaited<ReturnType<typeof import('../utils/data-source').getEntityManager>>,
  opts: RasterFormatCheckOptions,
  filePath: string,
  fileName: string,
  deviations: FormatDeviations,
): Promise<{ filePath: string; referenceReports: BandReferenceReport[] }> {
  const reasons = [
    deviations.notCog ? 'not a COG' : null,
    deviations.unitFormulas !== null
      ? 'unit conversion by formula'
      : deviations.unitFactors !== null
        ? `unit conversion x${deviations.unitFactors.join('/x')}`
        : null,
  ].filter(Boolean);
  log.info('Normalizing raster before ingest', { filePath, bands: opts.bands.map(b => b.band), reasons });

  const storage = FileService.getStorageEngine();
  const isS3 = ConfigService.getStorageConfig().storageMode === StorageModes.S3;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'raster-convert-'));
  const outputPath = path.join(workDir, `${path.basename(filePath).replace(/\.tif$/i, '')}_cog.tif`);

  try {
    await opts.onProgress?.(0, `Normalizing '${fileName}' (${reasons.join(', ')})...`);

    let inputPath: string;
    if (isS3) {
      inputPath = path.join(workDir, path.basename(filePath));
      // Piping to avoid OOM
      const stream = await storage.read(filePath);
      await pipeline(stream as Readable, createWriteStream(inputPath));
    } else {
      ({ mainFilePath: inputPath } = await FileService.getMainFilePath(filePath));
    }

    await opts.onProgress?.(20, `Converting '${fileName}' (${reasons.join(', ')})...`);
    // Resampling applies to the whole file, not per band: if any mapped band is categorical
    // (e.g. soil texture classes), NEAREST is used for all of them rather than averaging classes
    // in the rest into meaningless intermediate values.
    const resampling = opts.bands.some(b => b.isCategorical) ? 'NEAREST' : 'AVERAGE';
    const { path: producedPath, referenceReports } = await timed('convertRaster', () =>
      convertRaster(inputPath, outputPath, deviations, resampling, opts.onProgress),
    );

    // Deterministic so re-running a failed load overwrites its own output instead of piling up.
    const convertedKey = filePath.replace(/(\.tif)?$/i, '_cog.tif');

    await opts.onProgress?.(85, `Storing normalized '${fileName}'...`);
    if (await storage.fileExists(convertedKey)) {
      await storage.deleteFile(convertedKey);
    }
    await storage.write(convertedKey, createReadStream(producedPath));

    // filePath is the source here: the loader points the file back at its source before every
    // normalization, so a later one can start from unscaled pixels rather than this output.
    const metadataPatch: Partial<RasterFileMetadata> = {
      source_file_path: filePath,
      ...(deviations.unitFactors !== null ? { unit_conversion_applied: true } : {}),
    };
    await em.query(
      `UPDATE files SET file_path = $1, metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb, updated_at = now() WHERE id = $3`,
      [convertedKey, JSON.stringify(metadataPatch), opts.fileId],
    );
    log.info('Raster normalized', { from: filePath, to: convertedKey, bands: opts.bands.map(b => b.band), reasons });
    await opts.onProgress?.(100, `Normalized '${fileName}'`);

    return { filePath: convertedKey, referenceReports };
  } catch (error: any) {
    // Already says what went wrong, such as a band no map has Reference values for
    if (error instanceof JobError) throw error;
    throw new JobError('RL_CONVERSION_FAILED', { file_name: fileName, reasons: reasons.join(', ') }, error?.message);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function insertFootprintBatch(
  em: Awaited<ReturnType<typeof import('../utils/data-source').getEntityManager>>,
  rasterLayerId: string,
  batch: MultiPolygon[],
): Promise<void> {
  const geomWkb = batch.map(fp => multiPolygonToWkb(fp));
  await em.query(
    `WITH fp_ins AS (INSERT INTO raster_footprints (geom)
     SELECT ST_Multi(piece.geom)
     FROM unnest($1::bytea[]) AS v
     CROSS JOIN LATERAL ST_Subdivide(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromWKB(v), 4326)), 3), $3) AS piece(geom)
     ON CONFLICT (geom_hash) DO UPDATE SET id = raster_footprints.id
     RETURNING id)
     INSERT INTO raster_layer_footprints (raster_layer_id, raster_footprint_id)
     SELECT $2, id FROM fp_ins
     ON CONFLICT (raster_layer_id, raster_footprint_id) DO NOTHING;`,
    [geomWkb, rasterLayerId, SUBDIVIDE_MAX_VERTICES],
  );
}

/**
 * Reports progress across a fixed [20, 85] sub-range of the overall conversion — the caller owns
 * 0-20 (fetching the input) and 85-100 (storing the result). Only the COG translate
 * are slow enough to need their own live GDAL progress bar; the VRT + gdal_edit.py scale step just
 * edits metadata and returns near-instantly, so it gets no slice of its own.
 */
function stepProgress(
  onProgress: RasterConversionProgressCallback | undefined,
  start: number,
  end: number,
  description: string,
): GdalProgressCallback | undefined {
  if (!onProgress) return undefined;
  return percent => onProgress(start + (percent / 100) * (end - start), description);
}

/**
 * Converts the bands of a file whose conversion needs at least one formula, and returns a VRT that
 * stacks every band of the file, in order, as Float32 (the same type the scale path writes):
 *
 * - a band with a formula, or with a factor other than 1, is computed by gdal_calc into its own
 *   GeoTIFF; the formula's undefined results (NaN, ±Inf) and the input's no data become the band's
 *   no-data value (its own, or FORMULA_DEFAULT_NODATA when it declares none);
 * - any other band is passed through as a one-band VRT, so its pixels are not copied.
 *
 * A band whose formula needs Reference values first gets, for each of them, the map it reads them
 * from (chooseRasterReference), put onto the file's grid and read by gdal_calc as B, C and so on.
 * Where a chosen map has no value, the band gets none. Its valid pixels are counted before and
 * after for the Cleaning Report.
 *
 * gdalbuildvrt keeps the descriptions of the pass-through bands but not of the computed ones, which
 * are written back into the stacked VRT, so band names survive the conversion.
 */
async function applyUnitFormulas(
  inPath: string,
  tmpPrefix: string,
  unitFactors: number[],
  unitFormulas: (FormulaNode | null)[],
  references: { plans: Map<number, BandReferencePlan>; grid: BandGrid } | null,
  cleanup: string[],
): Promise<{ path: string; referenceReports: BandReferenceReport[] }> {
  const info = await GdalCLI.gdalinfo(inPath);
  const bands = info.bands ?? [];
  if (unitFormulas.length !== bands.length || unitFactors.length !== bands.length) {
    throw new Error(
      `expected one conversion per band, got ${unitFormulas.length} formula(s) and ${unitFactors.length} factor(s) for a raster reporting ${bands.length} band(s)`,
    );
  }

  const sources: string[] = [];
  const computedDescriptions = new Map<number, string>();
  const referenceReports: BandReferenceReport[] = [];
  for (let index = 0; index < bands.length; index++) {
    const band = index + 1;
    const formula: FormulaNode | null =
      unitFormulas[index] ??
      (unitFactors[index] !== 1 ? { kind: 'bin', op: '*', left: { kind: 'x' }, right: { kind: 'num', value: unitFactors[index]! } } : null);

    if (formula) {
      const noData = bands[index]?.noDataValue ?? FORMULA_DEFAULT_NODATA;
      const bandPath = `${tmpPrefix}_band${band}.tif`;
      const plan = references?.plans.get(band);
      const chosen = plan && references ? await chooseReferences(inPath, band, plan, references.grid, tmpPrefix, cleanup) : [];
      const letters = new Map(chosen.map(({ property }, i) => [property, GdalCLI.calcInputLetter(i + 1)]));
      const bind = (input: FormulaInput): string => {
        const letter = input.kind === 'x' ? 'A' : input.namespace === 'soil_properties' ? letters.get(input.name) : undefined;
        if (!letter) throw new Error(`no input for ${input.kind === 'ref' ? `{${input.namespace}:${input.name}}` : 'x'} in band ${band}`);
        return `${letter}.astype(numpy.float64)`;
      };
      const validBefore =
        plan && references ? await maskedValidPixels(inPath, band, [], references.grid, `${tmpPrefix}_band${band}_mask.tif`) : 0;

      cleanup.push(bandPath);
      await GdalCLI.calc(inPath, bandPath, {
        band,
        calc: numpyCalcExpression(formula, bind, noData),
        noData,
        creationOptions: ['TILED=YES', 'COMPRESS=ZSTD', 'BIGTIFF=IF_SAFER'],
        inputs: chosen.map(({ path }) => ({ path, band: 1 })),
      });
      sources.push(bandPath);
      if (plan && references) {
        referenceReports.push({
          band,
          validBefore,
          validAfter: await validPixelCount(bandPath, references.grid.width, references.grid.height),
          references: chosen.map(({ property, candidate }) => ({ property, candidate })),
        });
      }
      const description = bands[index]?.description;
      if (description) computedDescriptions.set(band, description);
    } else {
      const bandPath = `${tmpPrefix}_band${band}.vrt`;
      await GdalCLI.translate(inPath, bandPath, ['-of', 'VRT', '-b', String(band), '-ot', 'Float32']);
      cleanup.push(bandPath);
      sources.push(bandPath);
    }
  }

  const stackedPath = `${tmpPrefix}_stacked.vrt`;
  await GdalCLI.buildVrt(stackedPath, sources, ['-separate']);
  cleanup.push(stackedPath);
  if (computedDescriptions.size > 0) {
    await writeBandDescriptions(stackedPath, computedDescriptions);
  }
  return { path: stackedPath, referenceReports };
}

/** For each Reference value a band needs, the map it reads it from; fails the load when one has none. */
async function chooseReferences(
  inPath: string,
  band: number,
  plan: BandReferencePlan,
  grid: BandGrid,
  tmpPrefix: string,
  cleanup: string[],
): Promise<ChosenReference[]> {
  const chosen: ChosenReference[] = [];
  for (const [property, candidates] of plan.candidates) {
    const choice = await chooseRasterReference(
      inPath,
      band,
      property,
      candidates,
      plan.period,
      grid,
      plan.overlapRatios,
      tmpPrefix,
      cleanup,
    );
    if (!choice) throw plan.notConvertible(property);
    log.info('Reference value map chosen', { band, property, raster_layer_id: choice.candidate.rasterLayerId });
    chosen.push(choice);
  }
  return chosen;
}

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** Sets `<Description>` on the given bands of a VRT gdalbuildvrt wrote, replacing any it has. */
async function writeBandDescriptions(vrtPath: string, descriptions: Map<number, string>): Promise<void> {
  let xml = await fs.readFile(vrtPath, 'utf8');
  for (const [band, description] of descriptions) {
    const opening = new RegExp(`(<VRTRasterBand\\b[^>]*\\bband="${band}"[^>]*>)(\\s*<Description>[^<]*</Description>)?`);
    if (!opening.test(xml)) throw new Error(`band ${band} not found in ${path.basename(vrtPath)}`);
    xml = xml.replace(opening, `$1\n    <Description>${escapeXml(description)}</Description>`);
  }
  await fs.writeFile(vrtPath, xml);
}

async function convertRaster(
  inPath: string,
  outPath: string,
  deviations: FormatDeviations,
  resampling: 'NEAREST' | 'AVERAGE',
  onProgress?: RasterConversionProgressCallback | undefined,
): Promise<{ path: string; referenceReports: BandReferenceReport[] }> {
  const tmpPrefix = outPath.replace(/\.tif$/i, '');
  const cleanup: string[] = [];

  try {
    let translateSrc = inPath;
    let referenceReports: BandReferenceReport[] = [];
    const unscaleArgs: string[] = [];
    if (deviations.unitFormulas && deviations.unitFactors) {
      const references = deviations.references && deviations.grid ? { plans: deviations.references, grid: deviations.grid } : null;
      ({ path: translateSrc, referenceReports } = await applyUnitFormulas(
        inPath,
        tmpPrefix,
        deviations.unitFactors,
        deviations.unitFormulas,
        references,
        cleanup,
      ));
    } else if (deviations.unitFactors) {
      // gdal_edit.py broadcasts a lone -scale across every band, so a factor list shorter than the
      // band count would silently rescale bands nobody asked about — wrong pixel values rather than
      // a failure. checkFileFormat builds one factor per band; this asserts they still line up with
      // the raster actually being edited, which is the warp output when there was one.
      const srcBandCount = (await GdalCLI.gdalinfo(inPath)).bands?.length ?? 0;
      if (deviations.unitFactors.length !== srcBandCount) {
        throw new Error(
          `expected one conversion factor per band, got ${deviations.unitFactors.length} for a raster reporting ${srcBandCount} band(s)`,
        );
      }

      const vrtPath = `${tmpPrefix}.vrt`;
      await GdalCLI.translate(inPath, vrtPath, ['-of', 'VRT']);
      cleanup.push(vrtPath);
      // Grouped rather than interleaved (-scale a -scale b -offset 0 -offset 0): gdal_edit.py
      // collects each option into its own list and pairs them with bands by position.
      const editArgs: string[] = [];
      for (const factor of deviations.unitFactors) editArgs.push('-scale', String(factor));
      for (const _ of deviations.unitFactors) editArgs.push('-offset', '0');
      await GdalCLI.editInPlace(vrtPath, editArgs);
      translateSrc = vrtPath;
      unscaleArgs.push('-unscale', '-ot', 'Float32');
    }

    await GdalCLI.translate(
      translateSrc,
      outPath,
      [
        '--config',
        'GDAL_CACHEMAX',
        '512',
        '--config',
        'GDAL_NUM_THREADS',
        'ALL_CPUS',
        '-of',
        'COG',
        ...unscaleArgs,
        '-co',
        'COMPRESS=ZSTD',
        '-co',
        'BLOCKSIZE=512',
        '-co',
        // AUTO carries over overviews the source already has, resampled however it was built.
        'OVERVIEWS=AUTO',
        '-co',
        'BIGTIFF=YES',
        '-co',
        'NUM_THREADS=ALL_CPUS',
        '-co',
        `OVERVIEW_RESAMPLING=${resampling}`,
      ],
      stepProgress(onProgress, 20, 85, 'Converting to Cloud Optimized GeoTIFF...'),
    );

    return { path: outPath, referenceReports };
  } finally {
    await Promise.all(cleanup.map(f => fs.rm(f, { force: true }).catch(() => {})));
  }
}

/**
 * Registers one band of a COG as a raster layer with its footprints, and returns the layer id.
 *
 * Reads the file exactly as it is on disk: normalizing it is the Raster Load's job, done once per
 * file for all of its mapped bands before any of them is ingested (checkFileFormat). An ingest must
 * not re-run that check itself — a unit conversion is derived from the mapping rather than from the
 * file, so it cannot tell scaled pixels from unscaled ones and would apply the factor a second time.
 *
 * Idempotent per (file, band): re-ingesting a band updates its layer in place rather than adding a
 * sibling, so a Raster Load that failed part-way can simply be re-run. Writes nothing at dataset
 * level — updateRasterDatasetMetadata is the single writer of that (docs/adr/0018).
 */
export async function ingestRaster(opts: IngestRasterOptions): Promise<string> {
  const em = await getEntityManager();

  // files.file_path is the single source of truth for where the data lives: normalization repoints
  // it at the converted output, so reading it here yields the normalized file when there was one.
  const [file] = await em.query(`SELECT file_path FROM files WHERE id = $1`, [opts.fileId]);
  const filePath: string | undefined = file?.file_path;
  if (!filePath) {
    throw new Error(`File ${opts.fileId} has no file_path`);
  }
  log.info('Starting raster ingest', { input: filePath, band: opts.band });

  // Phase 1: read the file header only — needed before inserting raster_layer to get
  // resolution/bbox. Resolution and bbox belong to the file; nodata is read per band.
  const { nodata, resolution, bbox } = await analyzeRasterMeta(filePath, opts.band);
  log.info('Raster metadata ready', { resolution, band: opts.band });
  // nodata_value is an int column, but Float32 rasters carry huge out-of-range sentinels (e.g. -3.4e+38)
  // that Postgres can't parse as an integer. Store those as null — it's just a marker, not real data.
  const INT4_MIN = -2147483648;
  const INT4_MAX = 2147483647;
  const roundedNodata = nodata == null ? null : Math.round(nodata);
  const dbNodataValue = roundedNodata != null && roundedNodata >= INT4_MIN && roundedNodata <= INT4_MAX ? roundedNodata : null;

  const bboxJson = JSON.stringify(bbox);

  const result = await timed('insert raster_layers', () =>
    em.query(
      `WITH
     sp AS (
       SELECT id, slug FROM soil_properties WHERE slug = $4 AND deleted_at IS NULL
     ),
     proc AS (
       SELECT id, slug FROM procedures WHERE slug = $5 AND deleted_at IS NULL
     )
     INSERT INTO raster_layers (
       file_id, dataset_id, band, soil_property_id, resolution_m,
       nodata_value, bbox, procedure_id, min_depth, max_depth,
       reference_period_start, reference_period_stop, description, is_categorical
     )
     SELECT
       $1::uuid, $2::uuid, $3::int, sp.id, $6::int,
       $7, ST_SetSRID(ST_GeomFromGeoJSON($8), 4326), proc.id, $9::smallint, $10::smallint,
       $11, $12,
       -- Wrapped rather than stored as a bare jsonb string so the column keeps saying what is in
       -- it and a second descriptive facet is an added key (docs/adr/0019).
       CASE WHEN $13::text IS NULL THEN NULL ELSE jsonb_build_object('description', $13::text) END, $14::boolean
     FROM sp LEFT JOIN proc ON true
     ON CONFLICT (file_id, band) WHERE deleted_at IS NULL DO UPDATE SET
       updated_at = now(),
       dataset_id = EXCLUDED.dataset_id,
       soil_property_id = EXCLUDED.soil_property_id,
       resolution_m = EXCLUDED.resolution_m,
       nodata_value = EXCLUDED.nodata_value,
       bbox = EXCLUDED.bbox,
       procedure_id = EXCLUDED.procedure_id,
       min_depth = EXCLUDED.min_depth,
       max_depth = EXCLUDED.max_depth,
       reference_period_start = EXCLUDED.reference_period_start,
       reference_period_stop = EXCLUDED.reference_period_stop,
       is_categorical = EXCLUDED.is_categorical,
       -- Refreshed like every sibling field: the band mapping is authoritative, so dropping
       -- layer_description from it clears the description on the next load.
       description = EXCLUDED.description
     RETURNING id`,
      [
        opts.fileId,
        opts.datasetId,
        opts.band,
        opts.soilPropertySlug,
        opts.procedureSlug ?? null,
        resolution,
        dbNodataValue,
        bboxJson,
        opts.minDepth,
        opts.maxDepth,
        opts.referencePeriodStart ?? null,
        opts.referencePeriodStop ?? null,
        opts.description ?? null,
        opts.isCategorical,
      ],
    ),
  );

  const rasterLayerId = (result as { id: string }[])[0]?.id;
  if (!rasterLayerId) {
    throw new Error(`Soil property '${opts.soilPropertySlug}' not found — cannot create raster layer`);
  }

  // Phase 2: stream footprint tiles in batches — each batch is inserted and released immediately.
  // Footprints are per band: a sibling band's mask can cover different ground.
  const dataSource = await getDataSource();
  const queryRunner = dataSource.createQueryRunner();
  let totalFootprints = 0;
  try {
    await queryRunner.connect();
    await queryRunner.query("SET statement_timeout = '600s';");

    // Drop this layer's existing links first so a re-ingest cannot leave footprints from a previous
    // run behind. For unchanged pixels the links are simply rebuilt identically; the reset only
    // matters when the file's contents changed under the same path. raster_footprints rows are
    // shared between layers by geom_hash, so only the links are removed here, never the geometry.
    await queryRunner.query(`DELETE FROM raster_layer_footprints WHERE raster_layer_id = $1`, [rasterLayerId]);

    await streamRasterFootprints(
      filePath,
      opts.band,
      async batch => {
        await insertFootprintBatch(queryRunner.manager, rasterLayerId, batch);
        totalFootprints += batch.length;
      },
      opts.onFootprintProgress,
    );
  } finally {
    // Put the connection back as it was found. Best-effort: a connection that cannot be reset is
    // being released anyway, and failing here would mask whatever went wrong above.
    await queryRunner.query('RESET statement_timeout').catch(() => {});
    await queryRunner.release();
  }

  log.info('Raster ingest complete', { filePath, band: opts.band, rasterLayerId, footprintCount: totalFootprints });
  return rasterLayerId;
}
