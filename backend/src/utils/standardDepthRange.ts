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
 * 3. otherwise none (null), like a Layer with no depth.
 *
 * A zero-thickness Layer takes the range holding its depth. Nothing is stored per Layer: every consumer gets
 * its SQL from the builders here, and depthRangeOf is the same test in TS, so both always agree.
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

/** SQL that is true when a Layer takes no range under `edges`: a depth is NULL, or rule step 3. Never NULL. */
export const depthRangeNullSql = (minDepth: string, maxDepth: string, edges: readonly number[]): string => {
  const anyRange = rangesOf(edges)
    .map(range => depthRangeMatchSql(minDepth, maxDepth, range))
    .join(' OR ');
  return `((${minDepth}) IS NULL OR (${maxDepth}) IS NULL OR NOT (${anyRange}))`;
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

/**
 * SQL that is true when the effective range of vector Layer `layer` within Dataset `ds` is one of `selected`
 * (null: no range or no depth). The effective range is the Layer's own, or its Dataset's when the Layer has no
 * recorded depth. A Layer with depth but no range stays without one: it matches only null.
 *
 * Written as `(own match OR no depth) AND (has depth OR Dataset match)`, which is the same thing, so that the first
 * part reads only `layers` and can combine IDX_layers_depth_mid with IDX_layers_no_depth.
 */
export const effectiveDepthRangeMatchSql = (
  layer: string,
  ds: string,
  selected: ReadonlyArray<DepthRange | null>,
  edges: readonly number[],
): string => {
  if (selected.length === 0) throw new Error('effectiveDepthRangeMatchSql needs at least one range');
  const anyOf = (minDepth: string, maxDepth: string) =>
    selected
      .map(range => (range === null ? depthRangeNullSql(minDepth, maxDepth, edges) : depthRangeMatchSql(minDepth, maxDepth, range)))
      .join(' OR ');
  const noDepth = `(${layer}.min_depth IS NULL OR ${layer}.max_depth IS NULL)`;
  const own = anyOf(`${layer}.min_depth`, `${layer}.max_depth`);
  const dataset = anyOf(`(${ds}.soil_depth->>'min')::int`, `(${ds}.soil_depth->>'max')::int`);
  return `((${own}) OR ${noDepth}) AND (NOT ${noDepth} OR (${dataset}))`;
};

/**
 * SQL for the start of the effective range of Layer `layer` (vector or raster) within Dataset `ds` under `edges`,
 * or NULL: the Layer's own, or its Dataset's when the Layer has no recorded depth, as effectiveDepthRangeMatchSql
 * matches it. What responses label a Layer with.
 */
export const effectiveDepthRangeCaseSql = (layer: string, ds: string, edges: readonly number[]): string => {
  const noDepth = `(${layer}.min_depth IS NULL OR ${layer}.max_depth IS NULL)`;
  const own = depthRangeCaseSql(`${layer}.min_depth`, `${layer}.max_depth`, edges);
  const dataset = depthRangeCaseSql(`(${ds}.soil_depth->>'min')::int`, `(${ds}.soil_depth->>'max')::int`, edges);
  return `(CASE WHEN ${noDepth} THEN ${dataset} ELSE ${own} END)`;
};

/** effectiveDepthRangeCaseSql as text for STRING_AGG, which skips NULLs: `'null'` for no range or no depth. */
export const effectiveDepthRangeStartTextSql = (layer: string, ds: string, edges: readonly number[]): string =>
  `COALESCE(${effectiveDepthRangeCaseSql(layer, ds, edges)}::text, 'null')`;

/** Range starts read back from a STRING_AGG of them, `'null'` for no range or no depth. */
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

/** The ranges of `edges` with these starts (null: no range or no depth), null first then by depth, without repeats. */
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

/**
 * A Depth Range Set by id, or null when there is none. A set's id and edges never change, so the long cache is
 * safe; `isActive` can be as old as the cache epoch poll.
 */
export const getDepthRangeSet = async (em: EntityManager, id: number): Promise<DepthRangeSet | null> => {
  const rows = await cachedQuery<DepthRangeSetRow[]>(
    em,
    'SELECT id, edges, is_active FROM depth_range_sets WHERE id = $1',
    [id],
    CACHE_TTL_REFERENCE_MS,
  );
  return rows[0] ? toDepthRangeSet(rows[0]) : null;
};

/**
 * The Depth Range Set a Filter's `depth_ranges` come from, or null when it has none: load it once per request and
 * hand its edges to the builders. Filters are checked against their set on write (FilterService.resolveDepthRanges),
 * so a missing set is a server error, never a reason to drop the depth criterion.
 */
export const getFilterDepthRangeSet = async (em: EntityManager, parameters: FilterCriteria): Promise<DepthRangeSet | null> => {
  if (parameters.depth_ranges === undefined) return null;
  const id = parameters.depth_range_set_id;
  if (id === undefined) throw new Error('A Filter has depth_ranges but no depth_range_set_id');
  const set = await getDepthRangeSet(em, id);
  if (!set) throw new Error(`Depth Range Set ${id} of a Filter does not exist`);
  return set;
};

/** A Filter's `depth_ranges` as the builders take them. */
export const selectedDepthRanges = (ranges: ReadonlyArray<FilterDepthRange | null>): (DepthRange | null)[] =>
  ranges.map(range => (range === null ? null : { start: range.min_depth, end: range.max_depth }));

/**
 * The SQL for a Filter's `depth_ranges` over vector or raster Layer `layer` (any alias with `min_depth`/`max_depth`)
 * of Dataset `ds`, or null when the Filter has none. `set` is the Filter's own set, as getFilterById loads it onto
 * the DataFilter: without it this throws, rather than drop the depth criterion.
 */
export const filterDepthRangeSql = (
  layer: string,
  ds: string,
  parameters: FilterCriteria,
  set: DepthRangeSet | null | undefined,
): string | null => {
  if (parameters.depth_ranges === undefined) return null;
  if (!set || set.id !== parameters.depth_range_set_id) {
    throw new Error(`The Depth Range Set ${parameters.depth_range_set_id} of a Filter's depth_ranges was not loaded`);
  }
  return effectiveDepthRangeMatchSql(layer, ds, selectedDepthRanges(parameters.depth_ranges), set.edges);
};

/**
 * The set a response labels a Filter's Layers with: the one getFilterById loaded (the Filter's own with
 * `depth_ranges`, else the active one), or the active set for a DataFilter made without one.
 */
export const labelDepthRangeSet = async (em: EntityManager, filter: { depthRangeSet?: DepthRangeSet | null }): Promise<DepthRangeSet> =>
  filter.depthRangeSet ?? (await getActiveDepthRangeSet(em));

/** A set as responses show it. */
export const depthRangeSetSummary = (set: DepthRangeSet): DepthRangeSetSummary => ({ id: set.id, edges: set.edges, active: set.isActive });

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
 * The midpoint rule over the GlobalSoilMap ranges (STANDARD_DEPTH_RANGES), used by data requests and
 * complex unit conversion.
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

/**
 * The SQL twin of standardDepthRangeOf, over two SQL expressions for the depths: an int, or NULL.
 * @deprecated Use depthRangeCaseSql with a Depth Range Set's edges.
 */
export const standardDepthRangeSql = (minDepth: string, maxDepth: string): string => {
  const bounded = STANDARD_DEPTH_RANGES.filter(range => range.end !== null);
  const last = STANDARD_DEPTH_RANGES[STANDARD_DEPTH_RANGES.length - 1]!;
  const branches = bounded.map(range => `WHEN (${minDepth} + ${maxDepth}) / 2.0 < ${range.end} THEN ${range.start}`).join('\n        ');
  return `CASE
        WHEN ${minDepth} IS NULL OR ${maxDepth} IS NULL THEN NULL
        ${branches}
        ELSE ${last.start}
      END`;
};
