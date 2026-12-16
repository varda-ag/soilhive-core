import { RequestData } from '../interfaces/RequestData';
import { SoilProperty } from '../interfaces/SoilProperty';
import SoilPropertyEntity from '../entities/SoilProperty';
import { getEntity, getEntities, idToSlug } from '../utils/slugs';
import { EntityType, UnitConversionType } from '../types/data';
import UnitConversionEntity from '../entities/UnitConversion';
import { CACHE_TTL_REFERENCE_MS } from '../utils/query-cache';
import { parseFormula } from '../utils/conversionFormula';

// By formula text. Conversions are reference data (one per row of the conversion table), so the
// cache stays small and each formula is parsed once per process.
const formulaParses = new Map<string, boolean>();

/**
 * Whether a COMPLEX or CONDITIONAL conversion can be applied: it has a formula, and the formula parses.
 * The vocabulary sync never writes one that doesn't, so this only guards against a stale row.
 */
const isApplicable = (formula: string | null | undefined): boolean => {
  const text = formula?.trim();
  if (!text) return false;
  let parses = formulaParses.get(text);
  if (parses === undefined) {
    try {
      parseFormula(text);
      parses = true;
    } catch {
      parses = false;
    }
    formulaParses.set(text, parses);
  }
  return parses;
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
   * @returns Replaces soil property IDs and category IDs with slugs and transforms SoilPropertyEntity into SoilProperty
   */
  idsToSlugs = async (
    requestData: RequestData,
    input: SoilPropertyEntity | SoilPropertyEntity[],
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
      const tmp = this.categoryToSlug(input);
      return idToSlug(tmp);
    }
    if (input.parent_property_id) {
      const repo = requestData.entityManager.getRepository(SoilPropertyEntity);
      const parent = await repo.findOneByOrFail({ id: input.parent_property_id });
      input.parent_property_id = parent.slug;
    }
    const tmp = this.categoryToSlug(input);
    return idToSlug(tmp);
  };

  /**
   * Also lists the original units the property can be mapped from: one per unit conversion, except a
   * COMPLEX or CONDITIONAL one that can't be applied (isApplicable). A CONDITIONAL conversion's depth,
   * area, extraction ratio and Reference values are filled by the platform, so none is held back.
   * A raster Band can't use Reference values yet: its load fails with a reason that says so.
   */
  categoryToSlug = (input: SoilPropertyEntity | SoilPropertyEntity[]): SoilProperty | SoilProperty[] => {
    if (Array.isArray(input)) {
      return input.map(e => this.categoryToSlug(e)) as SoilProperty[];
    }
    const { soil_property_category, unit_conversions, ...rest } = input;
    rest.category_id = soil_property_category.slug;
    const original_units_of_measurement = {};
    const filtered_unit_conversions: UnitConversionEntity[] = unit_conversions.filter(
      uc => ![UnitConversionType.COMPLEX, UnitConversionType.CONDITIONAL].includes(uc.type) || isApplicable(uc.conversion_formula),
    );
    for (const uc of filtered_unit_conversions) {
      original_units_of_measurement[uc.slug] = uc.original_unit_of_measurement;
    }
    return { ...rest, original_units_of_measurement };
  };
}
