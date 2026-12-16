import { StatusCodes } from 'http-status-codes';
import { DataCleaningConfig } from '../interfaces/DataMapping';
import { PropertyMapping, PropertyCleaningConfig } from '../interfaces/PropertyMapping';
import { RequestData } from '../interfaces/RequestData';
import { GISDataType, UnitConversionType } from '../types/data';
import { DetectableFields, type DataMappingObject, type LongFormatMapping } from '../types/DataMapping';
import type { RasterMappingObject, ResolvedBandMapping } from '../interfaces/RasterMapping';
import { ErrorResponse } from '../utils/error';
import { getSubject } from '../utils/auth';
import DataMappingEntity from '../entities/DataMapping';
import UnitConversionEntity from '../entities/UnitConversion';
import SoilPropertyEntity from '../entities/SoilProperty';
import ProcedureEntity from '../entities/Procedure';
import UnitConversionService from './UnitConversionService';
import SoilPropertyService from './SoilPropertyService';
import ProcedureService from './ProcedureService';
import { sanitizeField } from '../utils/utils';
import { hasClasses } from '../utils/soilPropertyClasses';
import { isLongMapping, longFormatProblem } from '../utils/longFormat';
import { parseExtractionRatio } from '../utils/extractionRatio';

// The mapping keys that are not source columns
const RESERVED_KEYS = ['drop_records', 'long_format'];

/**
 * The first two columns of a column mapping that are mapped the same way: to the same Soil
 * Property, procedure and unit conversion. Most likely a slip, and on a record where both hold
 * the same value the Bulk Load fails, since the two make one Observation. null when there is none.
 *
 * A Band Mapping is left alone: two bands of one property are two depths or periods. Its entries
 * are told apart by their depth keys, which a column's entry never has. The raster mapping step
 * requires both depths of every mapped band, so each band entry it saves carries them.
 */
export const sameWayMappedColumns = (mapping: DataMappingObject): [string, string] | null => {
  const seen = new Map<string, string>();
  for (const [column, entry] of Object.entries(mapping)) {
    if (RESERVED_KEYS.includes(column) || entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if ('min_depth' in entry || 'max_depth' in entry) continue;
    const { property_id, procedure_id, conversion_id } = entry as PropertyMapping;
    if (!property_id) continue;
    const key = JSON.stringify([property_id, procedure_id ?? null, conversion_id ?? null]);
    const first = seen.get(key);
    if (first !== undefined) return [first, column];
    seen.set(key, column);
  }
  return null;
};

/**
 * The slugs of every unit conversion a mapping names: on its columns, on its Bands, and on the
 * Measurement Types of a long File.
 */
export const mappedConversionSlugs = (mapping: DataMappingObject): string[] => {
  const slugs = new Set<string>();
  for (const [key, entry] of Object.entries(mapping)) {
    if (RESERVED_KEYS.includes(key) || entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const conversionId = (entry as PropertyMapping).conversion_id;
    if (conversionId) slugs.add(conversionId);
  }
  if (isLongMapping(mapping)) {
    for (const measurementType of (mapping.long_format as LongFormatMapping).measurement_types ?? []) {
      if (measurementType.conversion_id) slugs.add(measurementType.conversion_id);
    }
  }
  return [...slugs];
};

/**
 * A conversion that has no formula yet (a COMPLEX or CONDITIONAL row synced without one, such as
 * the n/core rows) cannot convert anything. The mapping step never offers one, but a mapping sent
 * straight to the API could still name it.
 */
const isUnusableConversion = (conversion: UnitConversionEntity): boolean =>
  conversion.type !== UnitConversionType.CATEGORY_MAPPING &&
  conversion.type !== UnitConversionType.IDENTITY &&
  !conversion.conversion_formula?.trim();

export default class DataMappingService {
  postDataMapping = async (requestData: RequestData, dataMapping: DataMappingObject): Promise<DataMappingEntity> => {
    const subject = getSubject(requestData);
    // Validate
    if (dataMapping.drop_records && !Array.isArray(dataMapping.drop_records)) {
      throw new ErrorResponse(`drop_records must be an array of numbers`, StatusCodes.BAD_REQUEST);
    }
    if (dataMapping.long_format !== undefined && typeof dataMapping.long_format !== 'string') {
      const problem = longFormatProblem(dataMapping);
      if (problem) {
        throw new ErrorResponse(problem, StatusCodes.BAD_REQUEST);
      }
    }
    const sameWay = sameWayMappedColumns(dataMapping);
    if (sameWay) {
      throw new ErrorResponse(
        `Columns '${sameWay[0]}' and '${sameWay[1]}' are mapped to the same soil property, procedure and unit. Map only one of them, or give them different procedures. ` +
          'For a band mapping, send min_depth and max_depth on each band, null when unknown.',
        StatusCodes.BAD_REQUEST,
      );
    }
    const conversionSlugs = mappedConversionSlugs(dataMapping);
    if (conversionSlugs.length > 0) {
      const conversions = await new UnitConversionService().getUnitConversionsBySlug(requestData, conversionSlugs);
      const unusable = conversions.find(isUnusableConversion);
      if (unusable) {
        throw new ErrorResponse(
          `The unit conversion from '${unusable.original_unit_of_measurement}' for '${unusable.soil_property?.slug ?? unusable.property_id}' has no formula yet, so it cannot convert values. ` +
            'Choose another unit, or leave this one unmapped.',
          StatusCodes.BAD_REQUEST,
        );
      }
    }
    const repo = requestData.entityManager.getRepository(DataMappingEntity);

    const result = await repo
      .createQueryBuilder()
      .insert()
      .into(DataMappingEntity)
      .values({
        data_mapping: dataMapping,
        created_by: subject,
      })
      .orUpdate(
        ['updated_at'], // on conflict update updated_at timestamp
        ['data_mapping_hash'], // the column with the UNIQUE constraint
      )
      .returning('*') // ensure we get the full record back (Postgres specific)
      .execute();

    const row = result.raw[0] as DataMappingEntity;

    return repo.create(row);
  };

  parseDataMapping = async (requestData: RequestData, id: string): Promise<DataCleaningConfig> => {
    const result: DataCleaningConfig = {
      metadata_cols: {},
      property_cols: {},
    };
    const dataMappingEntity = await this.getDataMapping(requestData, id);
    const data_mapping = dataMappingEntity.data_mapping;
    // The Measurement Types of a long File stand where the property columns of a wide one do, each
    // under the column the pivot gives it in the raw table (docs/adr/0081)
    const long = isLongMapping(data_mapping) ? data_mapping.long_format : undefined;
    const longProperties: Record<string, PropertyMapping> = {};
    for (const { col, match: _match, ...props } of long?.measurement_types ?? []) {
      longProperties[col] = { ...props, property_id: props.property_id ?? long!.fixed_property_id! };
    }
    const propertyMappings: (PropertyMapping | string)[] = [
      ...Object.entries(data_mapping)
        .filter(([field]) => !RESERVED_KEYS.includes(field))
        .map(([, mapping]) => mapping as PropertyMapping | string),
      ...Object.values(longProperties),
    ];

    const conversionSlugs: string[] = [
      ...new Set(
        propertyMappings
          .filter(
            mapping =>
              typeof mapping === 'object' &&
              (mapping as PropertyMapping).conversion_id &&
              (mapping as PropertyMapping).conversion_id !== null,
          )
          .map(mapping => (mapping as PropertyMapping).conversion_id!),
      ),
    ];

    const ucService = new UnitConversionService();
    const ucInfos = await ucService.getUnitConversionsBySlug(requestData, conversionSlugs);

    let ucInfoMap: Map<string, UnitConversionEntity>;
    const propertySlugs: string[] = [
      ...new Set(
        propertyMappings
          .filter(mapping => typeof mapping === 'object' && (mapping as PropertyMapping).property_id !== undefined)
          .map(mapping => (mapping as PropertyMapping).property_id),
      ),
    ];

    const spService = new SoilPropertyService();
    const spInfos = await spService.getSoilPropertiesBySlug(requestData, propertySlugs);

    const spInfoMap = spInfos.reduce(
      (acc, info) => {
        acc[info.slug] = info;
        return acc;
      },
      {} as Map<string, SoilPropertyEntity>,
    );

    const procedureSlugs: string[] = [
      ...new Set(
        propertyMappings
          .filter(
            mapping =>
              typeof mapping === 'object' &&
              (mapping as PropertyMapping).procedure_id &&
              (mapping as PropertyMapping).procedure_id !== null,
          )
          .map(mapping => (mapping as PropertyMapping).procedure_id!),
      ),
    ];

    const pService = new ProcedureService();
    const pInfos = await pService.getProceduresBySlug(requestData, procedureSlugs);

    const pInfoMap = pInfos.reduce(
      (acc, info) => {
        acc[info.slug] = info;
        return acc;
      },
      {} as Map<string, ProcedureEntity>,
    );

    // Process metadata (string types) and property columns (object types)
    for (const [field, mapping] of [...Object.entries(data_mapping), ...Object.entries(longProperties)]) {
      if (long && field === 'long_format') continue;
      if ([DetectableFields.GEOMETRY, DetectableFields.LATITUDE, DetectableFields.LONGITUDE].includes(mapping as DetectableFields)) {
        continue;
      }
      const sanitizedField = sanitizeField(field);
      if (sanitizedField === 'drop_records') continue;
      if (typeof mapping === 'string' || mapping instanceof String) {
        result.metadata_cols[sanitizeField(mapping as string)] = sanitizedField;
      } else if (typeof mapping === 'object') {
        const props = mapping as PropertyMapping;
        const propsProcessed: PropertyCleaningConfig = props;
        ucInfoMap = ucInfos
          .filter(ucInfo => ucInfo.soil_property.slug == props.property_id)
          .reduce(
            (acc, info) => {
              acc[info.slug] = info;
              return acc;
            },
            {} as Map<string, UnitConversionEntity>,
          );
        const spInfo = spInfoMap[props.property_id];
        const ucInfo = props.conversion_id ? (ucInfoMap[props.conversion_id] ?? null) : null;
        const pInfo = props.procedure_id ? (pInfoMap[props.procedure_id] ?? null) : null;
        propsProcessed.property_id = spInfo.id;
        propsProcessed.property_code = spInfo.property_acronym;
        propsProcessed.standard_unit = spInfo.standard_unit;
        propsProcessed.classes = spInfo.classes ?? null;
        if (ucInfo) {
          propsProcessed.conversion_formula = ucInfo.conversion_formula;
          propsProcessed.conversion_type = ucInfo.type;
          propsProcessed.original_unit = ucInfo.original_unit_of_measurement;
        }
        if (pInfo) {
          propsProcessed.procedure_id = pInfo.id;
        }
        propsProcessed.extraction_ratio = pInfo ? parseExtractionRatio(pInfo.extraction_ratio?.name, pInfo.extraction_base?.name) : null;
        result.property_cols[sanitizedField] = propsProcessed;
      }
    }
    for (const requiredField of [DetectableFields.SAMPLING_DATE, DetectableFields.LICENSE]) {
      if (!result.metadata_cols[requiredField]) {
        result.metadata_cols[requiredField] = null;
      }
    }
    if (
      !result.metadata_cols[DetectableFields.DEPTH] &&
      !result.metadata_cols[DetectableFields.MIN_DEPTH] &&
      result.metadata_cols[DetectableFields.MAX_DEPTH]
    ) {
      result.metadata_cols[DetectableFields.MIN_DEPTH] = null;
      result.metadata_cols[DetectableFields.MAX_DEPTH] = null;
    }
    if (data_mapping.drop_records && Array.isArray(data_mapping.drop_records)) {
      result.drop_records = data_mapping.drop_records;
    }
    return result;
  };

  /**
   * Resolves a raster file's Band Mapping into per-band ingest input.
   *
   * Deliberately separate from parseDataMapping rather than a branch inside it (docs/adr/0017):
   * that function returns column-cleaning configuration, all of which is tabular, and it sanitises
   * every key into a DB-safe SQL identifier — a transformation a band mapping key cannot survive.
   *
   * Band numbers are parsed but not validated against the file here; the loader does that, so
   * every band failure is raised from one place before any ingest writes anything. The same holds
   * for a band's additional resources: they reference Files, and checking those belongs with the
   * rest of the loader's pre-flight validation rather than here.
   */
  parseRasterDataMapping = async (requestData: RequestData, id: string): Promise<ResolvedBandMapping[]> => {
    const dataMappingEntity = await this.getDataMapping(requestData, id);
    const mapping = dataMappingEntity.data_mapping as unknown as RasterMappingObject;

    const entries = Object.entries(mapping).filter(
      ([, bandMapping]) => bandMapping !== null && typeof bandMapping === 'object' && !Array.isArray(bandMapping),
    );

    const propertySlugs = [...new Set(entries.map(([, b]) => b.property_id).filter(Boolean))];
    const conversionSlugs = [...new Set(entries.map(([, b]) => b.conversion_id).filter((s): s is string => !!s))];
    const procedureSlugs = [...new Set(entries.map(([, b]) => b.procedure_id).filter((s): s is string => !!s))];

    const [properties, conversions, procedures] = await Promise.all([
      propertySlugs.length ? new SoilPropertyService().getSoilPropertiesBySlug(requestData, propertySlugs) : Promise.resolve([]),
      conversionSlugs.length ? new UnitConversionService().getUnitConversionsBySlug(requestData, conversionSlugs) : Promise.resolve([]),
      procedureSlugs.length ? new ProcedureService().getProceduresBySlug(requestData, procedureSlugs) : Promise.resolve([]),
    ]);

    const propertyBySlug = new Map(properties.map(p => [p.slug, p]));
    const conversionBySlug = new Map(conversions.map(c => [c.slug, c]));
    const procedureBySlug = new Map(procedures.map(p => [p.slug, p]));

    return entries.map(([key, bandMapping]) => {
      const property = propertyBySlug.get(bandMapping.property_id);
      const conversion = bandMapping.conversion_id ? conversionBySlug.get(bandMapping.conversion_id) : undefined;
      // Presence, not resolvability: an unknown procedure slug already threw in getProceduresBySlug.
      const procedureSlug = bandMapping.procedure_id && procedureBySlug.has(bandMapping.procedure_id) ? bandMapping.procedure_id : null;
      const procedure = procedureSlug ? procedureBySlug.get(procedureSlug) : undefined;

      return {
        band: Number(key),
        soilPropertySlug: bandMapping.property_id,
        procedureSlug,
        minDepth: bandMapping.min_depth ?? null,
        maxDepth: bandMapping.max_depth ?? null,
        referencePeriodStart: bandMapping.reference_period_start ?? null,
        referencePeriodStop: bandMapping.reference_period_stop ?? null,
        standardUnit: property?.standard_unit ?? null,
        originalUnit: conversion?.original_unit_of_measurement ?? null,
        conversionFormula: conversion?.conversion_formula ?? null,
        extractionRatio: procedure ? parseExtractionRatio(procedure.extraction_ratio?.name, procedure.extraction_base?.name) : null,
        extractionRatioName: procedure?.extraction_ratio?.name ?? null,
        isCategorical: hasClasses(property?.classes),
        layerDescription: bandMapping.layer_description ?? null,
        additionalResources: Array.isArray(bandMapping.additional_resources) ? bandMapping.additional_resources : [],
      };
    });
  };

  /**
   * The mappings of tabular Files, what a new vector File's columns are matched against. A Band
   * Mapping is keyed by band number, so a column named `1` would otherwise take a band's entry:
   * mappings linked only to raster Datasets are left out. A mapping linked to no Dataset is kept,
   * as before.
   */
  getColumnMappings = async (requestData: RequestData): Promise<DataMappingEntity[]> => {
    return await requestData.entityManager
      .getRepository(DataMappingEntity)
      .createQueryBuilder('dm')
      .where(
        `NOT EXISTS (
           SELECT 1 FROM dataset_file_mappings dfm JOIN datasets d ON d.id = dfm.dataset_id
           WHERE dfm.data_mapping_id = dm.id AND d.gis_datatype = :raster
         ) OR EXISTS (
           SELECT 1 FROM dataset_file_mappings dfm JOIN datasets d ON d.id = dfm.dataset_id
           WHERE dfm.data_mapping_id = dm.id AND d.gis_datatype IS DISTINCT FROM :raster
         )`,
        { raster: GISDataType.RASTER },
      )
      .getMany();
  };

  /**
   * The long_format of each long mapping, newest first: what earlier answers to Measurement Types
   * are read from (docs/adr/0081). Wide mappings, the most of them, are left in the database.
   */
  getLongFormats = async (requestData: RequestData): Promise<LongFormatMapping[]> => {
    const rows: { long_format: LongFormatMapping }[] = await requestData.entityManager.query(
      `SELECT data_mapping -> 'long_format' AS long_format
       FROM data_mappings
       WHERE jsonb_typeof(data_mapping -> 'long_format') = 'object' AND deleted_at IS NULL
       ORDER BY created_at DESC`,
    );
    return rows.map(row => row.long_format);
  };

  getDataMapping = async (requestData: RequestData, id: string): Promise<DataMappingEntity> => {
    const repo = requestData.entityManager.getRepository(DataMappingEntity);
    const dataMapping = await repo.findOneBy({ id });
    if (!dataMapping) {
      throw new ErrorResponse(`Mapping with ID ${id} not found`, StatusCodes.NOT_FOUND);
    }
    return dataMapping;
  };

  deleteDataMapping = async (requestData: RequestData, id: string): Promise<void> => {
    const repo = requestData.entityManager.getRepository(DataMappingEntity);

    // check if it exists first to throw a 404 if not found
    const mapping = await repo.findOneBy({ id });
    if (!mapping) {
      throw new ErrorResponse(`Mapping with ID ${id} not found`, StatusCodes.NOT_FOUND);
    }

    // Soft delete sets the deleted_at column
    await repo.softDelete(id);
  };
}
