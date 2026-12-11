/**
 * The id of a vector Filter Layer: its Dataset, Soil Property and procedure slugs, without the procedure
 * for Observations that have none (ADR 0091). A slug has no `:`, and a raster Filter Layer's id is a uuid,
 * so the kinds never clash.
 */
export const vectorLayerId = (datasetSlug: string, soilPropertySlug: string, procedureSlug?: string | null): string =>
  [datasetSlug, soilPropertySlug, procedureSlug].filter(Boolean).join(':');
