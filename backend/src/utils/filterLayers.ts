/**
 * The id of a vector Filter Layer: its Dataset, Soil Property and procedure slugs, without the procedure
 * for Observations that have none (ADR 0091). A slug has no `:`, and a raster Filter Layer's id is a uuid,
 * so the kinds never clash.
 */
export const vectorLayerId = (datasetSlug: string, soilPropertySlug: string, procedureSlug?: string | null): string =>
  [datasetSlug, soilPropertySlug, procedureSlug].filter(Boolean).join(':');

/** The slugs a vector Filter Layer id names, or null when it is not one: two or three non-empty parts. */
export const parseVectorLayerId = (id: string): { dataset: string; soilProperty: string; procedure: string | null } | null => {
  const parts = id.split(':');
  if ((parts.length !== 2 && parts.length !== 3) || parts.some(part => part === '')) {
    return null;
  }
  return { dataset: parts[0]!, soilProperty: parts[1]!, procedure: parts[2] ?? null };
};
