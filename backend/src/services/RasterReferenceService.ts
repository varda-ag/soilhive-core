import fs from 'fs/promises';
import { REFERENCE_VALID_PIXEL_FLOOR, type RasterReferenceCandidate } from '../data-layer/ReferenceLayers';
import { GdalCLI } from '../utils/GdalCLI';
import FileService from './FileService';
import { periodRank, type DateSpan } from './ReferenceValueService';

/**
 * Reference values for a raster Band (docs/adr/0093), used by the Raster Load when it converts a
 * Band whose formula needs one. For each property the formula names, one Raster Layer is chosen for
 * the whole Band, put onto the Band's grid, and read by gdal_calc next to the Band. Pixels the chosen
 * map has no value for get no value: no other map fills them.
 */

/** The pixel grid of the file being converted, which every map is put onto. */
export interface BandGrid {
  /** The file's CRS, as gdalinfo reports it. */
  crs: string;
  /** In the file's CRS: [xMin, yMin, xMax, yMax]. */
  extent: [number, number, number, number];
  width: number;
  height: number;
  resolutionM: number;
}

/** A candidate with the number of the Band's valid pixels it has a value for. */
export interface ScoredCandidate {
  candidate: RasterReferenceCandidate;
  validPixels: number;
}

/** The map chosen for one property of one Band, put onto the Band's grid. */
export interface ChosenReference {
  property: string;
  candidate: RasterReferenceCandidate;
  /** A VRT on the Band's grid; gdal_calc reads it as one more input. */
  path: string;
}

/**
 * For each Raster Layer id, the share of its footprint within the Band's extent (see
 * referenceOverlapRatios); a layer missing from the map counts as 0.
 */
export type OverlapRatios = Map<string, number>;

/**
 * The candidates left once those with fewer valid pixels than REFERENCE_VALID_PIXEL_FLOOR of the best
 * one are dropped; none when no candidate has a single valid pixel.
 */
const aboveFloor = (scored: ScoredCandidate[]): ScoredCandidate[] => {
  const best = Math.max(0, ...scored.map(s => s.validPixels));
  return best === 0 ? [] : scored.filter(s => s.validPixels >= best * REFERENCE_VALID_PIXEL_FLOOR);
};

/**
 * The Raster Layers whose overlap ratio can change which candidate wins: those above the floor at
 * the finest resolution, when there are two or more of them. Empty otherwise, so the ratio, which
 * reads every footprint piece of each map, is not worked out when it can't change the result.
 */
export function overlapTies(scored: ScoredCandidate[]): string[] {
  const kept = aboveFloor(scored);
  const finest = Math.min(...kept.map(s => s.candidate.resolutionM));
  const tied = kept.filter(s => s.candidate.resolutionM === finest);
  return tied.length > 1 ? tied.map(s => s.candidate.rasterLayerId) : [];
}

/**
 * The candidates in the order they are chosen, the first winning. Candidates below the floor are
 * left out (see aboveFloor). The rest go finest resolution first; then the one whose footprint lies
 * most within the Band (`overlapRatios`, needed only for overlapTies); then by period (see
 * periodRank: overlapping the Band's period, then the nearest; the latest when the Band has none; no
 * period last); then the oldest.
 */
export function rankRasterReferences(
  scored: ScoredCandidate[],
  bandPeriod: DateSpan | null,
  overlapRatios: OverlapRatios = new Map(),
): ScoredCandidate[] {
  const overlap = (s: ScoredCandidate): number => overlapRatios.get(s.candidate.rasterLayerId) ?? 0;
  return aboveFloor(scored).sort(
    (a, b) =>
      a.candidate.resolutionM - b.candidate.resolutionM ||
      overlap(b) - overlap(a) ||
      comparePeriods(periodRank(a.candidate, bandPeriod), periodRank(b.candidate, bandPeriod)) ||
      a.candidate.createdAt.getTime() - b.candidate.createdAt.getTime() ||
      a.candidate.rasterLayerId.localeCompare(b.candidate.rasterLayerId),
  );
}

// Infinity - Infinity is NaN, which sort reads as "equal" only by luck
const comparePeriods = (a: number, b: number): number => (a === b ? 0 : a < b ? -1 : 1);

/**
 * Puts one band of a map onto the Band's grid as a VRT, so nothing is written until gdal_calc reads
 * it. A map coarser than the Band is read with nearest neighbour, so each of its pixels keeps its
 * value; a finer one is averaged over each Band pixel, its no-data pixels left out.
 */
export async function warpOntoGrid(candidate: RasterReferenceCandidate, grid: BandGrid, outPath: string): Promise<void> {
  const { mainFilePath } = await FileService.getMainFilePath(candidate.filePath);
  await GdalCLI.warp(mainFilePath, outPath, [
    '-of',
    'VRT',
    '-b',
    String(candidate.band),
    // The File's recorded CRS is authoritative (ADR 0026)
    ...(candidate.wkt ? ['-s_srs', candidate.wkt] : []),
    '-t_srs',
    grid.crs,
    '-te',
    ...grid.extent.map(String),
    '-ts',
    String(grid.width),
    String(grid.height),
    '-r',
    candidate.resolutionM > grid.resolutionM ? 'near' : 'average',
    '-dstnodata',
    String(candidate.nodata),
    '-overwrite',
  ]);
}

/**
 * How many pixels of a raster have a value: from GDAL's statistics, which give the share of valid
 * pixels rounded, so the count is an estimate. The statistics GDAL caches next to the file are
 * removed, so they are never carried into the converted file.
 */
export async function validPixelCount(path: string, width: number, height: number): Promise<number> {
  try {
    const info = await GdalCLI.gdalinfo(path, { stats: true });
    const percent = Number(info.bands?.[0]?.metadata?.['']?.['STATISTICS_VALID_PERCENT'] ?? 0);
    return Math.round(((Number.isFinite(percent) ? percent : 0) / 100) * width * height);
  } finally {
    await fs.rm(`${path}.aux.xml`, { force: true }).catch(() => {});
  }
}

/**
 * How many pixels of `band` of `inPath` have a value, and a value in every one of `inputs` too
 * (rasters on the same grid): a mask gdal_calc writes as 1 where all of them have one.
 */
export async function maskedValidPixels(
  inPath: string,
  band: number,
  inputs: Array<{ path: string; band: number }>,
  grid: Pick<BandGrid, 'width' | 'height'>,
  maskPath: string,
): Promise<number> {
  try {
    await GdalCLI.calc(inPath, maskPath, {
      band,
      inputs,
      calc: 'numpy.ones(A.shape)',
      noData: 0,
      type: 'Byte',
      creationOptions: ['TILED=YES', 'COMPRESS=ZSTD', 'BIGTIFF=IF_SAFER'],
    });
    return await validPixelCount(maskPath, grid.width, grid.height);
  } finally {
    await fs.rm(maskPath, { force: true }).catch(() => {});
  }
}

/**
 * Chooses, for one property, the map one Band of `inPath` takes its Reference values from (see
 * rankRasterReferences), from candidates already narrowed to that property and the Band's Standard
 * Depth Range. Every candidate is put onto the grid and counted; `overlapRatios` is called only when
 * the finest candidates tie (see overlapTies). Null when no candidate has a value over any valid
 * pixel of the Band.
 *
 * Every VRT written is added to `cleanup`, which the caller removes once the conversion is done.
 */
export async function chooseRasterReference(
  inPath: string,
  band: number,
  property: string,
  candidates: RasterReferenceCandidate[],
  bandPeriod: DateSpan | null,
  grid: BandGrid,
  overlapRatios: (rasterLayerIds: string[]) => Promise<OverlapRatios>,
  tmpPrefix: string,
  cleanup: string[],
): Promise<ChosenReference | null> {
  const warped = new Map<string, string>();
  const scored: ScoredCandidate[] = [];
  for (const [index, candidate] of candidates.entries()) {
    // Subproperty codes are letters, digits and underscores, so they are safe in a file name
    const path = `${tmpPrefix}_band${band}_${property}_${index}.vrt`;
    cleanup.push(path);
    await warpOntoGrid(candidate, grid, path);
    warped.set(candidate.rasterLayerId, path);
    const validPixels = await maskedValidPixels(
      inPath,
      band,
      [{ path, band: 1 }],
      grid,
      `${tmpPrefix}_band${band}_${property}_${index}_mask.tif`,
    );
    scored.push({ candidate, validPixels });
  }

  const tied = overlapTies(scored);
  const [winner] = rankRasterReferences(scored, bandPeriod, tied.length > 0 ? await overlapRatios(tied) : new Map());
  if (!winner) return null;
  return { property, candidate: winner.candidate, path: warped.get(winner.candidate.rasterLayerId)! };
}
