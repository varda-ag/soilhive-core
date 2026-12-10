/**
 * The id of a vector Filter Layer: its Dataset and Soil Property slugs (ADR 0091). A slug has no `:`,
 * and a raster Filter Layer's id is a uuid, so the two kinds never clash.
 */
export const vectorLayerId = (datasetSlug: string, soilPropertySlug: string): string => `${datasetSlug}:${soilPropertySlug}`;
