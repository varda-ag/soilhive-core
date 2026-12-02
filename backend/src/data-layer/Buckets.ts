import { BucketKeys, STANDARD_DEPTH_RANGES, ValueCount } from '../jobs/data-requests/types';
import { DepthRanges } from '../types/enums';
import { TimeAggregation } from '../interfaces/Job';
import { DepthRange } from '../interfaces/DatasetFilter';

/** Year Windows align to multiples of N, so a year always lands in the same one; `none` pools all years. */
export const yearStartSql = (timeAggregation: TimeAggregation): string => {
  if (timeAggregation === 'none') {
    return 'NULL::int';
  }
  // Interpolated into SQL.
  if (!Number.isInteger(timeAggregation) || timeAggregation < 1) {
    throw new Error(`Invalid time aggregation: ${timeAggregation}`);
  }
  return `CASE WHEN o.year IS NULL THEN NULL ELSE (FLOOR(o.year::numeric / ${timeAggregation}) * ${timeAggregation})::int END`;
};

/** Standard Depth Range holding the Layer's midpoint; `none` pools every depth under one key. */
export const depthStartSql = (depthRanges: DepthRanges): string => {
  if (depthRanges === DepthRanges.NONE) {
    return 'NULL::int';
  }
  const bounded = STANDARD_DEPTH_RANGES.filter(range => range.end !== null);
  const last = STANDARD_DEPTH_RANGES[STANDARD_DEPTH_RANGES.length - 1]!;
  const branches = bounded.map(range => `WHEN (o.min_depth + o.max_depth) / 2.0 < ${range.end} THEN ${range.start}`).join('\n        ');
  return `CASE
        WHEN o.min_depth IS NULL OR o.max_depth IS NULL THEN NULL
        ${branches}
        ELSE ${last.start}
      END`;
};

/**
 * Starts of the Standard Depth Ranges a Layer's depth overlaps, as an int[]. A zero-thickness Layer
 * is in the range holding its depth; a Layer with no depth is in none.
 */
export const depthRangeStartsSql = (minDepth: string, maxDepth: string): string => {
  const branches = STANDARD_DEPTH_RANGES.map(range => {
    const belowEnd = range.end === null ? '' : `${minDepth} < ${range.end} AND `;
    return `CASE WHEN ${belowEnd}(${maxDepth} > ${range.start} OR (${minDepth} = ${maxDepth} AND ${minDepth} >= ${range.start})) THEN ${range.start} END`;
  });
  return `ARRAY_REMOVE(ARRAY[${branches.join(', ')}]::int[], NULL)`;
};

/**
 * The years a Layer's period overlaps, as an int[]: from the year of `start` to the year of `stop`.
 * A one-sided period gives its one year; a Layer with no period gives none.
 */
export const yearsSql = (start: string, stop: string): string =>
  `ARRAY(SELECT generate_series(LEFT(COALESCE(${start}, ${stop}), 4)::int, LEFT(COALESCE(${stop}, ${start}), 4)::int))`;

/** The numbers sorted ascending, without repeats. */
export const distinctSorted = (numbers: number[]): number[] => [...new Set(numbers)].sort((a, b) => a - b);

const DEPTH_END_BY_START = new Map(STANDARD_DEPTH_RANGES.map(range => [range.start, range.end]));

/** The Standard Depth Ranges with these starts, sorted, without repeats. */
export const depthRangesFromStarts = (starts: number[]): DepthRange[] =>
  distinctSorted(starts).map(start => ({ min_depth: start, max_depth: DEPTH_END_BY_START.get(start) ?? null }));

/** Output keys for a bucket; a pooled dimension has none. */
export const bucketKeys = (
  yearStart: number | null,
  depthStart: number | null,
  timeAggregation: TimeAggregation,
  depthRanges: DepthRanges,
): BucketKeys => ({
  ...(timeAggregation === 'none' ? {} : { year_start: yearStart, year_end: yearStart === null ? null : yearStart + timeAggregation - 1 }),
  ...(depthRanges === DepthRanges.STANDARD
    ? { depth_start: depthStart, depth_end: depthStart === null ? null : (DEPTH_END_BY_START.get(depthStart) ?? null) }
    : {}),
});

/** `n_observations` for a Soil Property, `n_scores` for a Soil Index Run's scores. */
export const valueCount = (count: number, scores: boolean): ValueCount => (scores ? { n_scores: count } : { n_observations: count });
