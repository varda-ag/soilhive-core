/**
 * Suggested values for the raster mapping step.
 *
 * A Band Mapping is keyed by band number, so the vector way of suggesting a mapping — the same
 * column name was mapped before — has nothing to match on. What a raster File does have is its
 * name, and often the other Files of its Dataset: tiles of one map, or one property at several
 * depths. These rules read the name, and reuse the Dataset's own saved Band Mappings for Files
 * whose names differ only in their numbers.
 *
 * Pure functions only, so the rules can be tested against many names without React.
 */
import type { DataMappingObject, FileDescriptor, PropertyMapping, RasterFileDescriptorMetadata, SoilProperty } from 'types/backend';
import { isValidDepthPair } from './rasterDepth';

export type RasterFile = FileDescriptor & { metadata: RasterFileDescriptorMetadata };

export const isRasterFile = (file: FileDescriptor): file is RasterFile => !!file.metadata && !!file.metadata.is_raster;

/** What a File's name says, worked out once per File. */
export interface NameFacts {
  /** The name with every run of digits as `#`: Files with the same key are one series. */
  seriesKey: string;
  depth: { min: string; max: string } | null;
  referencePeriod: { start: string; stop: string } | null;
  bandCount: number;
}

/** The values a suggestion can fill on a row, named as the mapping step names them. */
export interface BandSuggestion {
  conceptId?: string;
  unitId?: string;
  procedureId?: string;
  minDepth?: string;
  maxDepth?: string;
  referencePeriodStart?: string;
  referencePeriodStop?: string;
  layerDescription?: string;
}

export interface BandRow {
  rowId: string;
  fileId: string;
  bandKey: number;
}

// ---------------------------------------------------------------------------
// Names
// ---------------------------------------------------------------------------

/** Lower case, without the extension. An extension starts with a letter, so `0-0.3m` keeps its `.3m`. */
export const nameStem = (fileName: string): string => fileName.toLowerCase().replace(/\.[a-z][a-z0-9]{0,4}$/, '');

/**
 * The File's own name, then its folders from the inside out. A File from a ZIP is named after its path
 * in it: `maps_2020/clay/0-5cm.tif` is read as `0-5cm`, `clay`, `maps_2020`.
 */
const nameParts = (fileName: string): string[] => nameStem(fileName).split('/').reverse();

/**
 * What the nearest part of a File's name says, so that `soc_maps/clay_0-5cm.tif` is clay. `read` gives
 * undefined for a part that says nothing, and null for one that isn't clear: its folders can't settle that.
 */
function readNearest<T>(fileName: string, read: (part: string) => T | null | undefined): T | null {
  for (const part of nameParts(fileName)) {
    const found = read(part);
    if (found !== undefined) return found;
  }
  return null;
}

export const seriesKey = (fileName: string): string => nameStem(fileName).replace(/\d+/g, '#');

const NUMBER = String.raw`\d+(?:\.\d+)?`;

// Two numbers joined by `-`, `_` or `..`, with an optional unit (centimetres when there is none):
// `0-5cm`, `0_30`, `0..30`, `0-0.3m`. Not inside a word or a longer number, so `h2o_5` or
// `v1.0-5` are not read as depths.
const DEPTH_PAIR = new RegExp(String.raw`(?<![a-z0-9.])(${NUMBER})\s*(?:\.\.|-|_)\s*(${NUMBER})\s*(cm|m)?(?![a-z0-9])`);

// A run of digits starting with 0, read as 0 to the rest: `030` is 0–30, `0100` is 0–100. The rest
// must be two digits or more and not start with 0, so tile numbers such as `01` or `001` aren't read
// as depths.
const DEPTH_FROM_ZERO = /(?<![a-z0-9.])0([1-9]\d+)\s*(cm|m)?(?![a-z0-9.])/;

const YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;

const isYearLike = (value: string): boolean => /^(?:19|20)\d{2}$/.test(value);

// `03` or `004`: a zero-padded counter, such as a tile's row or column. `0` alone is the surface.
const isZeroPadded = (value: string): boolean => /^0\d/.test(value);

/** Centimetres as text, or null when the value isn't a whole number of centimetres. */
const toCentimetres = (value: string, unit: string | undefined): string | null => {
  const cm = unit === 'm' ? Number(value) * 100 : Number(value);
  const rounded = Math.round(cm);
  return Math.abs(cm - rounded) < 1e-9 ? String(rounded) : null;
};

interface DepthMatch {
  min: string;
  max: string;
  start: number;
  end: number;
}

/**
 * Every match, overlapping ones included: each search starts one character after the last match
 * began, so `2015_0-30` still finds `0-30` after `2015_0` is turned down as a year.
 */
function* overlappingMatches(pattern: RegExp, text: string): Generator<RegExpExecArray> {
  const re = new RegExp(pattern.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    yield m;
    re.lastIndex = m.index + 1;
  }
}

function depthMatches(stem: string): DepthMatch[] {
  const matches: DepthMatch[] = [];
  for (const m of overlappingMatches(DEPTH_PAIR, stem)) {
    const [text, from, to, unit] = m;
    // Without a unit, a pair of years such as `2000_2020` is a reference period, and a pair of
    // padded counters such as `tile_03_04` is a tile, not a depth.
    if (!unit && [from, to].some(n => isYearLike(n) || isZeroPadded(n))) continue;
    const min = toCentimetres(from, unit);
    const max = toCentimetres(to, unit);
    if (min !== null && max !== null) matches.push({ min, max, start: m.index, end: m.index + text.length });
  }
  for (const m of overlappingMatches(DEPTH_FROM_ZERO, stem)) {
    const [text, to, unit] = m;
    const max = toCentimetres(to, unit);
    if (max !== null) matches.push({ min: '0', max, start: m.index, end: m.index + text.length });
  }
  return matches.filter(d => isValidDepthPair(d.min, d.max));
}

// The read* rules below give undefined when a text says nothing, and null when what it says isn't clear

function readDepth(stem: string): NameFacts['depth'] | undefined {
  const ranges = new Set(depthMatches(stem).map(d => `${d.min}|${d.max}`));
  if (ranges.size === 0) return undefined;
  if (ranges.size > 1) return null;
  const [min, max] = [...ranges][0].split('|');
  return { min, max };
}

/** The depth range a name holds, in centimetres. Nothing when it holds none, or two different ones. */
export const depthFromName = (stem: string): NameFacts['depth'] => readDepth(stem) ?? null;

function readReferencePeriod(stem: string): NameFacts['referencePeriod'] | undefined {
  const depths = depthMatches(stem);
  const years = new Set<string>();
  for (const m of stem.matchAll(YEAR)) {
    const start = m.index;
    const end = start + m[0].length;
    if (depths.some(d => start < d.end && end > d.start)) continue;
    years.add(m[0]);
  }
  if (years.size === 0) return undefined;
  if (years.size > 2) return null;
  const sorted = [...years].sort();
  return { start: sorted[0], stop: sorted[sorted.length - 1] };
}

/** One year gives start and stop of that year; two give start and stop, earliest first; more give nothing. */
export const referencePeriodFromName = (stem: string): NameFacts['referencePeriod'] => readReferencePeriod(stem) ?? null;

// Bands that describe how sure a prediction is rather than the soil itself. Leaving a band unmapped
// is how it is kept out of the load (CONTEXT.md, Band Mapping), so they get no property.
const UNCERTAINTY_WORDS = new Set(['sd', 'std', 'stdev', 'uncertainty', 'uncert', 'variance', 'count', 'error']);
const UNCERTAINTY_QUANTILE = /(?:^|[^a-z0-9])q0?[._]?(?:05|95)(?![0-9])/;

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * Where a phrase (an acronym, slug or name) is found in a name's words, as a span of word
 * positions, or null. The phrase must appear as whole words, in order, or as one word with its
 * parts joined.
 */
function phraseSpan(nameWords: string[], phrase: string | undefined): { start: number; end: number } | null {
  if (!phrase) return null;
  const phraseWords = words(phrase);
  // One letter matches too much (`n`, `p`, `k`): a property is then found by its name instead.
  if (phraseWords.join('').length < 2) return null;
  for (let i = 0; i + phraseWords.length <= nameWords.length; i++) {
    if (phraseWords.every((w, j) => nameWords[i + j] === w)) return { start: i, end: i + phraseWords.length };
  }
  const joinedAt = phraseWords.length > 1 ? nameWords.indexOf(phraseWords.join('')) : -1;
  return joinedAt >= 0 ? { start: joinedAt, end: joinedAt + 1 } : null;
}

const hasClasses = (property: SoilProperty): boolean => !!property.classes && Object.keys(property.classes).length > 0;

const isUncertainty = (stem: string): boolean => words(stem).some(w => UNCERTAINTY_WORDS.has(w)) || UNCERTAINTY_QUANTILE.test(stem);

function readProperty(stem: string, properties: SoilProperty[], hasCategoryLabels: boolean): string | null | undefined {
  if (isUncertainty(stem)) return null;
  const nameWords = words(stem);

  // Each property's widest match among its acronym, slug and name
  const found: { id: string; start: number; end: number }[] = [];
  for (const property of properties) {
    if (hasCategoryLabels && !hasClasses(property)) continue;
    const spans = [property.property_acronym, property.id, property.property_name]
      .map(phrase => phraseSpan(nameWords, phrase))
      .filter(span => span !== null);
    if (spans.length === 0) continue;
    const widest = spans.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    found.push({ id: property.id, ...widest });
  }

  const within = (a: { start: number; end: number }, b: { start: number; end: number }) =>
    b.start <= a.start && a.end <= b.end && b.end - b.start > a.end - a.start;
  const outermost = found.filter(a => !found.some(b => within(a, b)));
  if (outermost.length === 0) return undefined;
  return outermost.length === 1 ? outermost[0].id : null;
}

/**
 * The soil property a name points to. A property found inside the words of another one's match
 * doesn't count (`carbon` within `soil_organic_carbon`), so the name of the longer one wins. Nothing
 * when no property is found, when two are found in different words (`clay_soc`), or when the name
 * marks an uncertainty band. A band with class labels can only be a property with classes.
 */
export const propertyFromName = (stem: string, properties: SoilProperty[], hasCategoryLabels: boolean): string | null =>
  readProperty(stem, properties, hasCategoryLabels) ?? null;

/** The soil property a File's name points to. Nothing when any part of it marks an uncertainty: `uncertainty/clay.tif` isn't clay. */
const propertyFromFileName = (fileName: string, properties: SoilProperty[], hasCategoryLabels: boolean): string | null =>
  nameParts(fileName).some(isUncertainty) ? null : readNearest(fileName, part => readProperty(part, properties, hasCategoryLabels));

/** A band description in the form the name rules read: lower case, with dashes as hyphens (`0–5 cm`). */
const descriptionText = (description: string): string => description.toLowerCase().replace(/[\u2012-\u2015]/g, '-');

/** A unit in the form compared: lower case, no spaces (`g / kg` is `g/kg`). */
const unitText = (unit: string): string => unit.toLowerCase().replace(/\s+/g, '');

/**
 * The unit option of a property whose name is the band's unit, or null unless exactly one is.
 * Options are the property's original units, keyed by unit conversion.
 */
export function unitFromBand(unit: string, property: SoilProperty | undefined): string | null {
  const wanted = unitText(unit);
  const matches = Object.entries(property?.original_units_of_measurement ?? {}).filter(([, name]) => unitText(name) === wanted);
  return matches.length === 1 ? matches[0][0] : null;
}

export function nameFacts(file: RasterFile): NameFacts {
  return {
    seriesKey: seriesKey(file.name),
    depth: readNearest(file.name, readDepth),
    referencePeriod: readNearest(file.name, readReferencePeriod),
    bandCount: file.metadata.raster_bands.length,
  };
}

/**
 * Whether two rows are the same band of two Files of one series, so that what one measures the
 * other measures too: Files whose names differ only in numbers, with the same bands.
 */
export function isSameSeriesBand(a: BandRow, b: BandRow, factsByFileId: Record<string, NameFacts>): boolean {
  if (a.fileId === b.fileId || a.bandKey !== b.bandKey) return false;
  const fa = factsByFileId[a.fileId];
  const fb = factsByFileId[b.fileId];
  return !!fa && !!fb && fa.seriesKey === fb.seriesKey && fa.bandCount === fb.bandCount;
}

/** Whether depth is shared within a series: only when neither name holds one, as with tiles of one map. */
export const isDepthShared = (a: BandRow, b: BandRow, factsByFileId: Record<string, NameFacts>): boolean =>
  !factsByFileId[a.fileId]?.depth && !factsByFileId[b.fileId]?.depth;

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

export interface SuggestionInput {
  rows: BandRow[];
  files: FileDescriptor[];
  /** Saved Band Mappings, by File: every File of the Dataset, loaded ones included. A File with none is absent. */
  savedByFileId: Record<string, DataMappingObject>;
  /** Files already loaded: their rows are shown as loaded and never changed. */
  readOnlyFileIds: Set<string>;
  /** The properties the step offers (parents left out). */
  properties: SoilProperty[];
}

const savedEntry = (saved: DataMappingObject | undefined, bandKey: number): PropertyMapping | null => {
  const entry = saved?.[String(bandKey)];
  return entry && typeof entry !== 'string' && entry.property_id ? entry : null;
};

/**
 * The suggested values for each row of a File with no saved Band Mapping, keyed by row id.
 * Rows of a File saved before (bands it leaves out were left unmapped on purpose) and rows of
 * loaded Files get none.
 *
 * Per field, the first source with a value wins. "Own text" is the File's name and the band's
 * description: the description first for a multi-band File, whose name says nothing about each
 * band, the name first for a single-band one.
 * - property, unit, laboratory method: the same band of another File of the series in this
 *   Dataset; then the band's `detected_band_mapping` (another Dataset); for the property, then its
 *   own text (a multi-band File's name is not used). The unit and laboratory method come from the
 *   source the property came from; failing that, the unit is the property's unit option named as
 *   the band's unit, when exactly one is;
 * - layer description: the same band of another File of the series in this Dataset;
 * - depth: its own text; then the other File, only when neither name holds a depth;
 * - reference period: its own text; then the other File.
 *
 * A property is suggested only with a valid depth, so a row the user hasn't touched never blocks
 * Continue.
 */
export function suggestBandMappings({
  rows,
  files,
  savedByFileId,
  readOnlyFileIds,
  properties,
}: SuggestionInput): Record<string, BandSuggestion> {
  const rasterFiles = files.filter(isRasterFile);
  const factsByFileId = Object.fromEntries(rasterFiles.map(f => [f.id, nameFacts(f)]));
  const fileById = Object.fromEntries(rasterFiles.map(f => [f.id, f]));
  const result: Record<string, BandSuggestion> = {};

  for (const row of rows) {
    const file = fileById[row.fileId];
    const facts = factsByFileId[row.fileId];
    if (!file || !facts || readOnlyFileIds.has(row.fileId)) continue;
    // A File with a saved Band Mapping has been through the step, whether the mapping names some of
    // its bands or none ({} is only saved on Save or Continue): a band it leaves out was left
    // unmapped on purpose
    if (savedByFileId[row.fileId] !== undefined) continue;

    // The same band of another File of the series that has a saved property
    const source = rasterFiles
      .map(other => ({ other, entry: savedEntry(savedByFileId[other.id], row.bandKey) }))
      .find(({ other, entry }) => entry && isSameSeriesBand(row, { ...row, fileId: other.id }, factsByFileId));
    const fromSeries = source?.entry ?? null;
    const shareDepth = !!source && isDepthShared(row, { ...row, fileId: source.other.id }, factsByFileId);

    const suggestion: BandSuggestion = {};

    const band = file.metadata.raster_bands.find(b => b.band_number === row.bandKey);
    const multiBand = facts.bandCount > 1;
    const described = band?.description ? descriptionText(band.description) : null;
    // The band's own text, in the order it is read: the description first for a multi-band File
    const ownFirst = <T>(fromName: T | null, fromDescription: T | null): T | null =>
      multiBand ? (fromDescription ?? fromName) : (fromName ?? fromDescription);

    const depth =
      ownFirst(facts.depth, described ? depthFromName(described) : null) ??
      (shareDepth && fromSeries?.min_depth != null && fromSeries.max_depth != null
        ? { min: String(fromSeries.min_depth), max: String(fromSeries.max_depth) }
        : null);
    if (depth) {
      suggestion.minDepth = depth.min;
      suggestion.maxDepth = depth.max;
    }

    // The name rules for the property read a multi-band File's band descriptions, never its name
    const hasLabels = !!band?.category_labels;
    const fromName = multiBand ? null : propertyFromFileName(file.name, properties, hasLabels);
    const fromText = ownFirst(fromName, described ? propertyFromName(described, properties, hasLabels) : null);
    // What the same band of the series was mapped to in another Dataset, found by the backend at upload
    const fromOtherDataset = file.metadata.detected_band_mapping?.[String(row.bandKey)];
    const detected = fromOtherDataset && properties.some(p => p.id === fromOtherDataset.property_id) ? fromOtherDataset : null;
    // The unit and procedure only come along with the property of the same source
    const propertySource = fromSeries?.property_id ? fromSeries : detected;
    const conceptId = propertySource?.property_id ?? fromText;
    if (conceptId && depth) {
      suggestion.conceptId = conceptId;
      const unitId =
        propertySource?.conversion_id ||
        (band?.unit
          ? unitFromBand(
              band.unit,
              properties.find(p => p.id === conceptId),
            )
          : null);
      if (unitId) suggestion.unitId = unitId;
      if (propertySource?.procedure_id) suggestion.procedureId = propertySource.procedure_id;
    }

    const referencePeriod =
      ownFirst(facts.referencePeriod, described ? referencePeriodFromName(described) : null) ??
      (fromSeries?.reference_period_start || fromSeries?.reference_period_stop
        ? { start: fromSeries.reference_period_start ?? '', stop: fromSeries.reference_period_stop ?? '' }
        : null);
    if (referencePeriod?.start) suggestion.referencePeriodStart = referencePeriod.start;
    if (referencePeriod?.stop) suggestion.referencePeriodStop = referencePeriod.stop;

    if (fromSeries?.layer_description) suggestion.layerDescription = fromSeries.layer_description;

    if (Object.keys(suggestion).length > 0) result[row.rowId] = suggestion;
  }
  return result;
}
