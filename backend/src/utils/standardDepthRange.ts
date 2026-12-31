import { EntityManager } from 'typeorm';
import { STANDARD_DEPTH_RANGES } from '../jobs/data-requests/types';
import { CACHE_TTL_REFERENCE_MS, cachedQuery } from './query-cache';
import type { DepthRange as FilterDepthRange, DepthRangeSetSummary, FilterCriteria } from '../interfaces/DatasetFilter';

/**
 * Standard Depth Ranges, worked out at query time from a Depth Range Set's edges.
 * Under a set, a Layer takes at most one range:
 *
 * 1. the range holding more than half of its depth interval;
 * 2. otherwise, when its midpoint is on an edge, the range below that edge (the deeper one);
 * 3. otherwise none: a spread Layer, such as 0–300 under {0, 30, 100, 200}.
 *
 * A zero-thickness Layer takes the range holding its depth. Nothing is stored per Layer: every consumer gets
 * its SQL from the builders here, and depthRangeOf is the same test in TS, so both always agree.
 *
 * Whether a Layer takes a given range depends only on that range's start and end, never on the other edges of
 * its set. So a Filter's `depth_ranges` match the same Layers under any set and store no set. A Filter's `null`
 * means no recorded depth (on the Layer, nor on its Dataset), so it doesn't depend on a set either; a spread
 * Layer matches no Filter range and no `null` (ADR 0096). Only labels in responses use a set: the active one.
 */

/** Depths are stored as smallint (migration DepthColumnsSmallint1798100010000). */
export const MAX_STORED_DEPTH_CM = 32767;

/** A Standard Depth Range in cm, `[start, end)`; `end` is null for the last, open range. */
export interface DepthRange {
  start: number;
  end: number | null;
}

/** A Depth Range Set as the builders and responses use it. */
export interface DepthRangeSet {
  id: number;
  edges: number[];
  isActive: boolean;
}

const assertWholeNumber = (value: number, what: string): void => {
  // The builders write edges into SQL as numbers, so anything else must never reach them
  if (!Number.isSafeInteger(value)) throw new Error(`Depth range ${what} must be a whole number, got ${value}`);
};

/** The ranges of a set: each edge starts one, which ends at the next edge; the last is open. */
export function rangesOf(edges: readonly number[]): DepthRange[] {
  edges.forEach(edge => assertWholeNumber(edge, 'edge'));
  return edges.map((start, i) => ({ start, end: edges[i + 1] ?? null }));
}

/** Whether a Layer with these depths takes `range`. The same test as depthRangeMatchSql. */
const takesRange = (minDepth: number, maxDepth: number, { start, end }: DepthRange): boolean => {
  const mid2 = minDepth + maxDepth;
  if (mid2 < 2 * start || (end !== null && mid2 >= 2 * end)) return false;
  const inside = (end === null ? maxDepth : Math.min(maxDepth, end)) - Math.max(minDepth, start);
  return minDepth === maxDepth || mid2 === 2 * start || 2 * inside > maxDepth - minDepth;
};

/** The start of the range a Layer takes under `edges`; null with a missing depth or no range (rule step 3). */
export function depthRangeOf(
  minDepth: number | null | undefined,
  maxDepth: number | null | undefined,
  edges: readonly number[],
): number | null {
  if (minDepth == null || maxDepth == null) return null;
  return rangesOf(edges).find(range => takesRange(minDepth, maxDepth, range))?.start ?? null;
}

/**
 * SQL that is true when a Layer with depths `minDepth` and `maxDepth` (SQL expressions, ints or NULL) takes
 * `range`, and NULL when either depth is NULL.
 *
 * The first line, the doubled midpoint within the range, never drops a match: more than half inside puts the
 * midpoint strictly inside, step 2 puts it on the start, and zero thickness puts it in `[start, end)`. It can use
 * IDX_layers_depth_mid, whose expression it must keep exactly: `(min_depth::int + max_depth::int)`. The casts also
 * keep a smallint sum from overflowing. The second line then drops the step-3 Layers whose midpoint is in range.
 */
export const depthRangeMatchSql = (minDepth: string, maxDepth: string, range: DepthRange): string => {
  assertWholeNumber(range.start, 'start');
  if (range.end !== null) assertWholeNumber(range.end, 'end');
  const min = `(${minDepth})::int`;
  const max = `(${maxDepth})::int`;
  const mid2 = `(${min} + ${max})`;
  const { start, end } = range;
  const inRange = end === null ? `${mid2} >= ${2 * start}` : `${mid2} >= ${2 * start} AND ${mid2} < ${2 * end}`;
  const top = end === null ? max : `LEAST(${max}, ${end})`;
  return `(${inRange} AND (${min} = ${max} OR ${mid2} = ${2 * start} OR 2 * (${top} - GREATEST(${min}, ${start})) > ${max} - ${min}))`;
};

/** SQL for the start of the range a Layer takes under `edges`, or NULL: the SQL form of depthRangeOf. */
export const depthRangeCaseSql = (minDepth: string, maxDepth: string, edges: readonly number[]): string => {
  // Ranges never overlap under the rule, so the order of the branches doesn't change the answer
  const branches = rangesOf(edges)
    .map(range => `WHEN ${depthRangeMatchSql(minDepth, maxDepth, range)} THEN ${range.start}`)
    .join('\n        ');
  return `CASE
        ${branches}
      END`;
};

/** SQL that is true when Layer `layer` (any alias with `min_depth`/`max_depth`) has no recorded depth. Never NULL. */
const layerNoDepthSql = (layer: string): string => `(${layer}.min_depth IS NULL OR ${layer}.max_depth IS NULL)`;

/** The depths of Dataset `ds` (its `soil_depth`), as SQL ints or NULL. */
const datasetDepthsSql = (ds: string): [string, string] => [`(${ds}.soil_depth->>'min')::int`, `(${ds}.soil_depth->>'max')::int`];

/** SQL that is true when neither Layer `layer` nor its Dataset `ds` has a recorded depth: what a Filter's `null` matches. */
const noEffectiveDepthSql = (layer: string, ds: string): string => {
  const [dsMin, dsMax] = datasetDepthsSql(ds);
  return `(${layerNoDepthSql(layer)} AND (${dsMin} IS NULL OR ${dsMax} IS NULL))`;
};

/**
 * SQL that is true when the effective range of Layer `layer` (vector or raster) within Dataset `ds` is one of
 * `selected`, where null means no recorded depth on the Layer nor on its Dataset. The effective range is the Layer's
 * own, or its Dataset's when the Layer has no recorded depth. A spread Layer (depth but no range) matches nothing.
 *
 * Written as `(own match OR no depth) AND (has depth OR Dataset match)`, which is the same thing, so that the first
 * part reads only `layers` and can combine IDX_layers_depth_mid with IDX_layers_no_depth.
 */
export const effectiveDepthRangeMatchSql = (layer: string, ds: string, selected: ReadonlyArray<DepthRange | null>): string => {
  if (selected.length === 0) throw new Error('effectiveDepthRangeMatchSql needs at least one range');
  const ranges = selected.filter((range): range is DepthRange => range !== null);
  const [dsMin, dsMax] = datasetDepthsSql(ds);
  const noDepth = layerNoDepthSql(layer);
  const own = ranges.map(range => depthRangeMatchSql(`${layer}.min_depth`, `${layer}.max_depth`, range));
  const dataset = ranges.map(range => depthRangeMatchSql(dsMin, dsMax, range));
  if (selected.includes(null)) dataset.push(`${dsMin} IS NULL OR ${dsMax} IS NULL`);
  const anyOf = (terms: string[]) => (terms.length === 0 ? 'FALSE' : terms.join(' OR '));
  return `((${anyOf(own)}) OR ${noDepth}) AND (NOT ${noDepth} OR (${anyOf(dataset)}))`;
};

/**
 * SQL for the start of the effective range of Layer `layer` (vector or raster) within Dataset `ds` under `edges`,
 * or NULL: the Layer's own, or its Dataset's when the Layer has no recorded depth. NULL for no recorded depth and
 * for a spread Layer alike. What responses label a Layer with, under the active set.
 */
export const effectiveDepthRangeCaseSql = (layer: string, ds: string, edges: readonly number[]): string => {
  const [dsMin, dsMax] = datasetDepthsSql(ds);
  const own = depthRangeCaseSql(`${layer}.min_depth`, `${layer}.max_depth`, edges);
  const dataset = depthRangeCaseSql(dsMin, dsMax, edges);
  return `(CASE WHEN ${layerNoDepthSql(layer)} THEN ${dataset} ELSE ${own} END)`;
};

/**
 * effectiveDepthRangeCaseSql as text for STRING_AGG, which skips NULLs: `'null'` for no recorded depth, as a
 * Filter's `null` matches it, and NULL (left out) for a spread Layer, which no Filter range or `null` matches.
 */
export const effectiveDepthRangeStartTextSql = (layer: string, ds: string, edges: readonly number[]): string =>
  `(CASE WHEN ${noEffectiveDepthSql(layer, ds)} THEN 'null' ELSE ${effectiveDepthRangeCaseSql(layer, ds, edges)}::text END)`;

/** Range starts read back from a STRING_AGG of them, `'null'` for no recorded depth. */
export const parseDepthRangeStarts = (list: string | null | undefined): (number | null)[] =>
  (list ?? '')
    .split(',')
    .filter(Boolean)
    .map(start => (start === 'null' ? null : Number(start)));

/** The range of `edges` that starts at `start`, as Filters and responses write it. */
export const depthRangeStartingAt = (start: number, edges: readonly number[]): FilterDepthRange => {
  const range = rangesOf(edges).find(candidate => candidate.start === start);
  if (!range) throw new Error(`No range of the Depth Range Set {${edges.join(',')}} starts at ${start}`);
  return { min_depth: range.start, max_depth: range.end };
};

/** The ranges of `edges` with these starts (null: no recorded depth), null first then by depth, without repeats. */
export const depthRangesFromStarts = (starts: ReadonlyArray<number | null>, edges: readonly number[]): (FilterDepthRange | null)[] => {
  const unique = [...new Set(starts)];
  const numbers = unique.filter((start): start is number => start !== null).sort((a, b) => a - b);
  return [...(unique.includes(null) ? [null] : []), ...numbers.map(start => depthRangeStartingAt(start, edges))];
};

interface DepthRangeSetRow {
  id: number;
  edges: number[];
  is_active: boolean;
}

const toDepthRangeSet = (row: DepthRangeSetRow): DepthRangeSet => ({ id: row.id, edges: row.edges, isActive: row.is_active });

/** Every Depth Range Set, oldest first. Sets are never deleted and their edges never change. */
export const getDepthRangeSets = async (em: EntityManager): Promise<DepthRangeSet[]> => {
  const rows = await cachedQuery<DepthRangeSetRow[]>(
    em,
    'SELECT id, edges, is_active FROM depth_range_sets ORDER BY id',
    [],
    CACHE_TTL_REFERENCE_MS,
  );
  return rows.map(toDepthRangeSet);
};

/** A Filter's range as text, the same for equal ranges: `0-30`, `200-` for an open one, null for null. */
export const depthRangeKey = (range: FilterDepthRange | null): string | null =>
  range === null ? null : `${range.min_depth}-${range.max_depth ?? ''}`;

/** A Filter's `depth_ranges` without repeats, in the order each first appears. */
export const uniqueDepthRanges = (ranges: ReadonlyArray<FilterDepthRange | null>): (FilterDepthRange | null)[] => {
  const seen = new Set<string | null>();
  return ranges.filter(range => {
    const key = depthRangeKey(range);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * A Filter's `depth_ranges` as the builders take them, without repeats: the builders write about 900 bytes of SQL
 * for each range, so thousands of copies of one would make Postgres use gigabytes of memory.
 */
export const selectedDepthRanges = (ranges: ReadonlyArray<FilterDepthRange | null>): (DepthRange | null)[] =>
  uniqueDepthRanges(ranges).map(range => (range === null ? null : { start: range.min_depth, end: range.max_depth }));

/**
 * The SQL for a Filter's `depth_ranges` over Layer `layer` (vector or raster: any alias with `min_depth`/`max_depth`)
 * of Dataset `ds`, or null when the Filter has none. No set is needed (see the top of this module).
 */
export const filterDepthRangeSql = (layer: string, ds: string, parameters: FilterCriteria): string | null =>
  parameters.depth_ranges === undefined ? null : effectiveDepthRangeMatchSql(layer, ds, selectedDepthRanges(parameters.depth_ranges));

/** A set as responses show it. */
export const depthRangeSetSummary = (set: DepthRangeSet): DepthRangeSetSummary => ({ id: set.id, edges: set.edges });

/** The active Depth Range Set. Activating another set bumps the cache epoch, which clears this. */
export const getActiveDepthRangeSet = async (em: EntityManager): Promise<DepthRangeSet> => {
  const rows = await cachedQuery<DepthRangeSetRow[]>(
    em,
    'SELECT id, edges, is_active FROM depth_range_sets WHERE is_active',
    [],
    CACHE_TTL_REFERENCE_MS,
  );
  if (!rows[0]) throw new Error('No active Depth Range Set: the depth_range_sets table must hold one');
  return toDepthRangeSet(rows[0]);
};

/*
 * The midpoint rule over the GlobalSoilMap ranges (STANDARD_DEPTH_RANGES), still used by complex unit conversion
 * until it moves to the Depth Range Sets.
 */

/**
 * The start of the GlobalSoilMap range holding the Layer's midpoint; null when either depth is missing.
 * Ranges are `[start, end)`, so a midpoint on a boundary goes to the deeper range.
 * @deprecated Use depthRangeOf with a Depth Range Set's edges.
 */
export function standardDepthRangeOf(minDepth: number | null | undefined, maxDepth: number | null | undefined): number | null {
  if (minDepth == null || maxDepth == null) return null;
  const midpoint = (minDepth + maxDepth) / 2;
  const range = STANDARD_DEPTH_RANGES.find(({ end }) => end === null || midpoint < end);
  return range!.start;
}
