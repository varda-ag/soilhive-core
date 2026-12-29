import { EntityManager } from 'typeorm';
import type { DetectedBandMapping, RasterBandMetadata } from '../interfaces/File';
import type { DataMappingObject } from '../types/DataMapping';
import { GISDataType } from '../types/data';
import { MappingIds, loadMappingSlugs, withCurrentSlugs } from './MappingSlugs';

/**
 * The series key of a File name, in SQL: lower case, the extension taken off, each run of digits
 * as `#`. `clay_0-5cm_mean.tif` and `clay_100-200cm_mean.tif` share the key `clay_#-#cm_mean`.
 * The frontend's `seriesKey` (frontend/src/utilities/rasterBandSuggestions.ts) is the same rule.
 */
const seriesKeySql = (name: string): string =>
  String.raw`regexp_replace(regexp_replace(lower(${name}), '\.[a-z][a-z0-9]{0,4}$', ''), '[0-9]+', '#', 'g')`;

/**
 * Whether `key` is `path` without its outer folders, as a File from a ZIP is named after its path in it:
 * `clay_#-#cm` is `maps/clay_#-#cm`. Not for a key of only numbers and a depth unit: `#-#cm` could be
 * `clay/#-#cm` or `sand/#-#cm`.
 */
const endsPathSql = (path: string, key: string): string =>
  String.raw`(right(${path}, length(${key}) + 1) = '/' || ${key} AND regexp_replace(${key}, '#\s*c?m(?![a-z])', '', 'g') ~ '[^#\s._/-]')`;

/**
 * The series key of a band description: the same, with no extension to take off (`pH.h2o` would
 * lose its `.h2o`). `Clay 0-5 cm` and `Clay 15-30 cm` share the key `clay #-# cm`.
 */
const descriptionKeySql = (description: string): string => String.raw`regexp_replace(lower(btrim(${description})), '[0-9]+', '#', 'g')`;

// The current Dataset File Mapping of each File in each Dataset (docs/adr/0023)
const CURRENT_MAPPINGS = `
  SELECT DISTINCT ON (dfm.dataset_id, dfm.file_id) dfm.dataset_id, dfm.file_id, dfm.data_mapping_id, dfm.updated_at, dfm.id
  FROM dataset_file_mappings dfm
  WHERE dfm.deleted_at IS NULL AND dfm.file_id IS NOT NULL
  ORDER BY dfm.dataset_id, dfm.file_id, dfm.updated_at DESC, dfm.id DESC`;

// Raster Files mapped in a raster Dataset, nothing deleted
const MAPPED_RASTER_FILES = `
  FROM current_mappings c
  JOIN datasets d ON d.id = c.dataset_id AND d.deleted_at IS NULL AND d.gis_datatype = '${GISDataType.RASTER}'
  JOIN files f ON f.id = c.file_id AND f.deleted_at IS NULL
  JOIN data_mappings dm ON dm.id = c.data_mapping_id AND dm.deleted_at IS NULL`;

// More than enough to find an entry for each band, and keeps a long series (thousands of tiles) cheap
const MAX_EARLIER_MAPPINGS = 50;

type BandEntry = MappingIds & { property_id: string };

const isBandEntry = (entry: unknown): entry is BandEntry =>
  entry !== null &&
  typeof entry === 'object' &&
  !Array.isArray(entry) &&
  typeof (entry as MappingIds).property_id === 'string' &&
  (entry as MappingIds).property_id !== '';

/**
 * The Band Mappings of earlier raster Files of the same series with the same number of bands, in
 * any raster Dataset: those of Files with the same key first, then those that differ in outer folders,
 * each newest first. Only each File's Current Dataset File Mapping counts
 * (docs/adr/0023); deleted Datasets, Files and mappings don't.
 */
const earlierBandMappings = async (entityManager: EntityManager, fileName: string, bandCount: number): Promise<DataMappingObject[]> => {
  const rows: { data_mapping: DataMappingObject }[] = await entityManager.query(
    `WITH current_mappings AS (${CURRENT_MAPPINGS})
     SELECT dm.data_mapping
     ${MAPPED_RASTER_FILES}
     CROSS JOIN LATERAL (SELECT ${seriesKeySql('f.name')} AS key) earlier
     CROSS JOIN (SELECT ${seriesKeySql('$1')} AS key) wanted
     WHERE f.metadata ->> 'is_raster' = 'true'
       AND jsonb_typeof(f.metadata -> 'raster_bands') = 'array'
       AND jsonb_array_length(f.metadata -> 'raster_bands') = $2
       AND (earlier.key = wanted.key OR ${endsPathSql('earlier.key', 'wanted.key')} OR ${endsPathSql('wanted.key', 'earlier.key')})
     ORDER BY earlier.key = wanted.key DESC, c.updated_at DESC, c.id DESC
     LIMIT ${MAX_EARLIER_MAPPINGS}`,
    [fileName, bandCount],
  );
  return rows.map(row => row.data_mapping);
};

/**
 * For each of the given descriptions, the entries earlier mapped bands with a description of the
 * same key were given, in any raster Dataset and whatever their band number or File, newest first.
 */
const earlierEntriesByDescription = async (entityManager: EntityManager, descriptions: string[]): Promise<Map<string, unknown[]>> => {
  if (descriptions.length === 0) return new Map();
  const rows: { description: string; entry: unknown }[] = await entityManager.query(
    `WITH current_mappings AS (${CURRENT_MAPPINGS}),
     wanted AS (SELECT DISTINCT w.description, ${descriptionKeySql('w.description')} AS key FROM unnest($1::text[]) AS w(description)),
     found AS (
       SELECT wanted.description,
              dm.data_mapping -> (b.band ->> 'band_number') AS entry,
              ROW_NUMBER() OVER (PARTITION BY wanted.description ORDER BY c.updated_at DESC, c.id DESC) AS position
       ${MAPPED_RASTER_FILES}
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(f.metadata -> 'raster_bands') = 'array' THEN f.metadata -> 'raster_bands' ELSE '[]'::jsonb END
       ) AS b(band)
       JOIN wanted ON wanted.key = ${descriptionKeySql("b.band ->> 'description'")}
       WHERE f.metadata ->> 'is_raster' = 'true'
     )
     SELECT description, entry FROM found WHERE position <= ${MAX_EARLIER_MAPPINGS} ORDER BY description, position`,
    [descriptions],
  );
  const byDescription = new Map<string, unknown[]>();
  for (const row of rows) byDescription.set(row.description, [...(byDescription.get(row.description) ?? []), row.entry]);
  return byDescription;
};

/**
 * What the bands of a new raster File were mapped to before, in other Datasets: for each band,
 * the property, unit conversion and procedure of the newest earlier mapping of
 * - a band with a description of the same series (differing only in numbers), when the band has a
 *   description, so bands are matched by what they are and not by their position;
 * - else, or when that finds nothing, the same band of a File of its series with as many bands.
 *
 * Slugs are the current ones; an entry whose property is gone is passed over for an older one.
 * Depths, reference periods, descriptions and resources describe the earlier Dataset, so they are
 * left out.
 */
export const detectBandMapping = async (
  entityManager: EntityManager,
  fileName: string,
  bands: Pick<RasterBandMetadata, 'band_number' | 'description'>[],
): Promise<DetectedBandMapping> => {
  if (bands.length === 0) return {};
  const descriptions = [...new Set(bands.map(b => b.description).filter((d): d is string => !!d))];
  const [mappings, byDescription] = await Promise.all([
    earlierBandMappings(entityManager, fileName, bands.length),
    earlierEntriesByDescription(entityManager, descriptions),
  ]);

  // Newest first: the description's entries, then the same band of the series
  const candidatesOf = (band: (typeof bands)[number]): BandEntry[] =>
    [
      ...(band.description ? (byDescription.get(band.description) ?? []) : []),
      ...mappings.map(mapping => mapping[String(band.band_number)]),
    ].filter(isBandEntry);

  const candidates = bands.flatMap(candidatesOf);
  if (candidates.length === 0) return {};
  const slugs = await loadMappingSlugs(entityManager, candidates);

  const detected: DetectedBandMapping = {};
  for (const band of bands) {
    for (const entry of candidatesOf(band)) {
      const current = withCurrentSlugs(entry, slugs);
      if (!current?.property_id) continue;
      detected[String(band.band_number)] = {
        property_id: current.property_id,
        conversion_id: current.conversion_id ?? null,
        procedure_id: current.procedure_id ?? null,
      };
      break;
    }
  }
  return detected;
};
