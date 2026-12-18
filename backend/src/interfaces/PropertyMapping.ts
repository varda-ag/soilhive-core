import { SoilPropertyClasses } from './SoilProperty';
import { UnitConversionType } from '../types/data';

export interface PropertyMapping {
  property_id: string;
  conversion_id?: string;
  min_val?: number;
  max_val?: number;
  procedure_id?: string;
}

export interface PropertyCleaningConfig extends PropertyMapping {
  /** The mapped Soil Property's subproperty code (`property_acronym`), the name `{soil_properties:…}` the conversion formula might reference it by. */
  property_code?: string;
  conversion_formula?: string;
  /** The mapped conversion's type: a COMPLEX or CONDITIONAL one with no formula cannot convert. */
  conversion_type?: UnitConversionType;
  /**
   * Litres of solution per kg of soil, from the mapped Procedure (as the conversion formula may reference it by `{procedure:extraction_ratio}`);
   * null when there is no Procedure or its ratio is not usable (see parseExtractionRatio).
   */
  extraction_ratio?: number | null;
  standard_unit?: string;
  original_unit?: string;
  classes?: SoilPropertyClasses | null;
}
