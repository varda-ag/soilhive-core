import { EntityManager } from 'typeorm';
import { BucketKeys, ValueCount } from '../jobs/data-requests/types';
import { DepthRanges } from '../types/enums';
import { TimeAggregation } from '../interfaces/Job';
import { getActiveDepthRangeSet, rangesOf } from '../utils/standardDepthRange';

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

/**
 * The edges a request groups depths under: the active Depth Range Set's for `standard`, read once per request so
 * staging and the output keys agree (ADR 0096). Nothing records the set: rows carry `depth_start` and `depth_end`.
 */
export const depthEdgesFor = async (em: EntityManager, depthRanges: DepthRanges): Promise<number[] | undefined> =>
  depthRanges === DepthRanges.STANDARD ? (await getActiveDepthRangeSet(em)).edges : undefined;

/** The Standard Depth Range staged for the Observation (see stageObservations); `none` pools every depth under one key. */
export const depthStartSql = (depthRanges: DepthRanges): string => (depthRanges === DepthRanges.NONE ? 'NULL::int' : 'o.depth_range_start');

/** The numbers sorted ascending, without repeats. */
export const distinctSorted = (numbers: number[]): number[] => [...new Set(numbers)].sort((a, b) => a - b);

/** The end of the range of `edges` starting at `depthStart`: null for the last, open range. */
const depthEndOf = (depthStart: number, edges: readonly number[]): number | null => {
  const range = rangesOf(edges).find(({ start }) => start === depthStart);
  if (!range) throw new Error(`No depth range starts at ${depthStart} under the edges ${edges.join(', ')}`);
  return range.end;
};

/** Output keys for a bucket; a pooled dimension has none. `depthEdges` are depthEdgesFor's, needed for `standard`. */
export const bucketKeys = (
  yearStart: number | null,
  depthStart: number | null,
  timeAggregation: TimeAggregation,
  depthRanges: DepthRanges,
  depthEdges?: readonly number[],
): BucketKeys => {
  const yearKeys: BucketKeys =
    timeAggregation === 'none' ? {} : { year_start: yearStart, year_end: yearStart === null ? null : yearStart + timeAggregation - 1 };
  if (depthRanges !== DepthRanges.STANDARD) return yearKeys;
  if (!depthEdges) throw new Error('bucketKeys needs the depth edges for standard depth ranges');
  return { ...yearKeys, depth_start: depthStart, depth_end: depthStart === null ? null : depthEndOf(depthStart, depthEdges) };
};

/** `n_observations` for a Soil Property, `n_scores` for a Soil Index Run's scores. */
export const valueCount = (count: number, scores: boolean): ValueCount => (scores ? { n_scores: count } : { n_observations: count });
