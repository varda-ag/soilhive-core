export type DepthErrorType = 'missing' | 'non_numeric' | 'not_integer' | 'negative' | 'too_deep' | 'range';

// 50 m below the surface, well past any soil survey
export const MAX_DEPTH_CM = 5000;

/**
 * The rules a single depth answers on its own, in the order the mapping step reports them.
 *
 * A depth is centimetres below the surface and lands in an `int` column on `raster_layers`, so a
 * fractional value is not stored as given — Postgres rounds it on the way in, and the layer then
 * describes an interval nobody chose. A negative depth describes nothing at all.
 *
 * Zero is allowed: it is the surface, and `0`–`30` is the commonest topsoil interval there is.
 * Max needs no separate floor, since `min < max` already puts it at 1 or above.
 *
 * The ceiling is checked here rather than on max alone: an inverted pair like `6000`-`100` is out
 * of range on the min, and saying so is more use than reporting only that min is not less
 * than max.
 */
export function getDepthValueError(depth: string | null): DepthErrorType | null {
  if (!depth) return 'missing';
  const value = Number(depth);
  if (!Number.isFinite(value)) return 'non_numeric';
  if (!Number.isInteger(value)) return 'not_integer';
  if (value < 0) return 'negative';
  if (value > MAX_DEPTH_CM) return 'too_deep';
  return null;
}

/**
 * Keyed per field, so a pair with one bad value turns only that input red rather than both.
 *
 * `range` is the one error belonging to the pair and not to either value, so it marks both. It is
 * reached only once each depth is individually valid: a pair failing any single-value rule cannot
 * be compared as a range.
 */
export function getDepthErrors(
  minDepth: string | null,
  maxDepth: string | null,
): { min: DepthErrorType | null; max: DepthErrorType | null } {
  const min = getDepthValueError(minDepth);
  const max = getDepthValueError(maxDepth);
  if (min !== null || max !== null) return { min, max };
  return Number(minDepth) >= Number(maxDepth) ? { min: 'range', max: 'range' } : { min: null, max: null };
}

/** Whether a depth pair passes every rule the mapping step checks. */
export const isValidDepthPair = (minDepth: string | null, maxDepth: string | null): boolean => {
  const { min, max } = getDepthErrors(minDepth, maxDepth);
  return min === null && max === null;
};
