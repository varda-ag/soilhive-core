import { RequestData } from '../interfaces/RequestData';
import { SoilProperty } from '../interfaces/SoilProperty';
import SoilPropertyEntity from '../entities/SoilProperty';
import { getEntity, getEntities, idToSlug } from '../utils/slugs';
import { EntityType, UnitConversionType } from '../types/data';
import UnitConversionEntity from '../entities/UnitConversion';
import { CACHE_TTL_REFERENCE_MS } from '../utils/query-cache';
import { formulaReferences, parseFormula } from '../utils/conversionFormula';

// By formula text. Conversions are reference data (one per row of the conversion table), so the
// cache stays small and each formula is parsed once per process.
const referenceValueNeeds = new Map<string, boolean>();

/** Whether the formula needs a Reference value (`{soil_properties:…}`). A formula that does not parse counts as needing one, so it is never offered. */
const needsReferenceValues = (formula: string): boolean => {
  let needs = referenceValueNeeds.get(formula);
  if (needs === undefined) {
    try {
      needs = formulaReferences(parseFormula(formula)).soilProperties.length > 0;
    } catch {
      needs = true;
    }
    referenceValueNeeds.set(formula, needs);
  }
  return needs;
};

export default class SoilPropertyService {
  getSoilProperties = async (requestData: RequestData): Promise<SoilPropertyEntity[]> => {
    const repo = requestData.entityManager.getRepository(SoilPropertyEntity);
    return await repo.find({ relations: ['soil_property_category', 'unit_conversions'], cache: CACHE_TTL_REFERENCE_MS });
  };

  getSoilProperty = async (requestData: RequestData, slug: string): Promise<SoilPropertyEntity> => {
    return await getEntity(requestData, SoilPropertyEntity, EntityType.SOIL_PROPERTY, slug, ['soil_property_category', 'unit_conversions']);
  };

  async getSoilPropertiesBySlug(requestData: RequestData, slugs: string[]): Promise<SoilPropertyEntity[]> {
    return await getEntities(requestData, SoilPropertyEntity, EntityType.SOIL_PROPERTY, slugs, ['soil_property_category']);
  }

  /**
   *
   * @param requestData Mandatory request information
   * @param input Single soil property or array. Note: when using an array, all properties must be included in the input (i.e., no missing parent properties).
   * @param includeConditionalConversions Boolean. Include every 'CONDITIONAL' unit conversion. By default only those that need no Reference value (pedotransfer functions such as `x / {soil_properties:BulDfine}`) are included.
   * @returns Replaces soil property IDs and category IDs with slugs and transforms SoilPropertyEntity into SoilProperty
   */
  idsToSlugs = async (
    requestData: RequestData,
    input: SoilPropertyEntity | SoilPropertyEntity[],
    includeConditionalConversions: boolean = false,
  ): Promise<SoilProperty | SoilProperty[]> => {
    if (Array.isArray(input)) {
      const idMap = input.reduce(
        (acc, item) => {
          acc[item.id] = item;
          return acc;
        },
        {} as Map<string, SoilPropertyEntity>,
      );
      for (const item of input) {
        if (item.parent_property_id) {
          // Replacing the parent_property_id with the corresponding slug
          item.parent_property_id = idMap[item.parent_property_id].slug;
        }
      }
      const tmp = this.categoryToSlug(input, includeConditionalConversions);
      return idToSlug(tmp);
    }
    if (input.parent_property_id) {
      const repo = requestData.entityManager.getRepository(SoilPropertyEntity);
      const parent = await repo.findOneByOrFail({ id: input.parent_property_id });
      input.parent_property_id = parent.slug;
    }
    const tmp = this.categoryToSlug(input, includeConditionalConversions);
    return idToSlug(tmp);
  };

  categoryToSlug = (
    input: SoilPropertyEntity | SoilPropertyEntity[],
    includeConditionalConversions: boolean,
  ): SoilProperty | SoilProperty[] => {
    if (Array.isArray(input)) {
      return input.map(e => this.categoryToSlug(e, includeConditionalConversions)) as SoilProperty[];
    }
    const { soil_property_category, unit_conversions, ...rest } = input;
    rest.category_id = soil_property_category.slug;
    const original_units_of_measurement = {};
    // A COMPLEX or CONDITIONAL conversion with no formula cannot be applied, so it is never offered.
    let filtered_unit_conversions: UnitConversionEntity[] = unit_conversions.filter(
      uc => !([UnitConversionType.COMPLEX, UnitConversionType.CONDITIONAL].includes(uc.type) && !uc.conversion_formula?.trim()),
    );
    if (!includeConditionalConversions) {
      // Depth, area and the extraction ratio are filled from the File and its Procedure; Reference
      // values (`{soil_properties:…}`) are not available yet, so those conversions stay hidden.
      filtered_unit_conversions = filtered_unit_conversions.filter(
        uc => uc.type !== UnitConversionType.CONDITIONAL || !needsReferenceValues(uc.conversion_formula!),
      );
    }
    for (const uc of filtered_unit_conversions) {
      original_units_of_measurement[uc.slug] = uc.original_unit_of_measurement;
    }
    return { ...rest, original_units_of_measurement };
  };
}
