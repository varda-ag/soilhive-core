import { STANDARD_DEPTH_RANGES } from '../jobs/data-requests/types';

/**
 * The midpoint rule that puts a Layer in one Standard Depth Range: the range holding the midpoint
 * of its depth interval. Ranges are `[start, end)`, so a midpoint on a boundary goes to the deeper
 * range (0–10 cm, midpoint 5, is in 5–15). The SQL and TS forms below must give the same answer.
 */

/** The start of the Standard Depth Range holding the Layer's midpoint; null when either depth is missing. */
export function standardDepthRangeOf(minDepth: number | null | undefined, maxDepth: number | null | undefined): number | null {
  if (minDepth == null || maxDepth == null) return null;
  const midpoint = (minDepth + maxDepth) / 2;
  const range = STANDARD_DEPTH_RANGES.find(({ end }) => end === null || midpoint < end);
  return range!.start;
}

/** The SQL twin of standardDepthRangeOf, over two SQL expressions for the depths: an int, or NULL. */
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
