import { EntityManager } from 'typeorm';
import type { DetectedBandMapping } from '../interfaces/File';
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

// More than enough to find an entry for each band, and keeps a long series (thousands of tiles) cheap
const MAX_EARLIER_MAPPINGS = 50;

const isBandEntry = (entry: unknown): entry is MappingIds & { property_id: string } =>
  entry !== null &&
  typeof entry === 'object' &&
  !Array.isArray(entry) &&
  typeof (entry as MappingIds).property_id === 'string' &&
  (entry as MappingIds).property_id !== '';

/**
 * The Band Mappings of earlier raster Files of the same series with the same number of bands, in
 * any raster Dataset, newest first. Only each File's Current Dataset File Mapping counts
 * (docs/adr/0023); deleted Datasets, Files and mappings don't.
 */
const earlierBandMappings = async (entityManager: EntityManager, fileName: string, bandCount: number): Promise<DataMappingObject[]> => {
  const rows: { data_mapping: DataMappingObject }[] = await entityManager.query(
    `WITH current_mappings AS (
       SELECT DISTINCT ON (dfm.dataset_id, dfm.file_id) dfm.dataset_id, dfm.file_id, dfm.data_mapping_id, dfm.updated_at, dfm.id
       FROM dataset_file_mappings dfm
       WHERE dfm.deleted_at IS NULL AND dfm.file_id IS NOT NULL
       ORDER BY dfm.dataset_id, dfm.file_id, dfm.updated_at DESC, dfm.id DESC
     )
     SELECT dm.data_mapping
     FROM current_mappings c
     JOIN datasets d ON d.id = c.dataset_id AND d.deleted_at IS NULL AND d.gis_datatype = $3
     JOIN files f ON f.id = c.file_id AND f.deleted_at IS NULL
     JOIN data_mappings dm ON dm.id = c.data_mapping_id AND dm.deleted_at IS NULL
     WHERE f.metadata ->> 'is_raster' = 'true'
       AND jsonb_typeof(f.metadata -> 'raster_bands') = 'array'
       AND jsonb_array_length(f.metadata -> 'raster_bands') = $2
       AND ${seriesKeySql('f.name')} = ${seriesKeySql('$1')}
     ORDER BY c.updated_at DESC, c.id DESC
     LIMIT ${MAX_EARLIER_MAPPINGS}`,
    [fileName, bandCount, GISDataType.RASTER],
  );
  return rows.map(row => row.data_mapping);
};

/**
 * What the bands of a new raster File were mapped to before, in other Datasets: for each band,
 * the property, unit conversion and procedure of the newest earlier mapping of the same band of a
 * File of its series. Slugs are the current ones; an entry whose property is gone is passed over
 * for an older one. Depths, reference periods, descriptions and resources describe the earlier
 * Dataset, so they are left out.
 */
export const detectBandMapping = async (
  entityManager: EntityManager,
  fileName: string,
  bandCount: number,
): Promise<DetectedBandMapping> => {
  if (bandCount < 1) return {};
  const mappings = await earlierBandMappings(entityManager, fileName, bandCount);
  const bandKeys = Array.from({ length: bandCount }, (_, i) => String(i + 1));
  const candidates = mappings.flatMap(mapping => bandKeys.map(key => mapping[key]).filter(isBandEntry));
  if (candidates.length === 0) return {};
  const slugs = await loadMappingSlugs(entityManager, candidates);

  const detected: DetectedBandMapping = {};
  for (const key of bandKeys) {
    for (const mapping of mappings) {
      const entry = mapping[key];
      if (!isBandEntry(entry)) continue;
      const current = withCurrentSlugs(entry, slugs);
      if (!current?.property_id) continue;
      detected[key] = {
        property_id: current.property_id,
        conversion_id: current.conversion_id ?? null,
        procedure_id: current.procedure_id ?? null,
      };
      break;
    }
  }
  return detected;
};
