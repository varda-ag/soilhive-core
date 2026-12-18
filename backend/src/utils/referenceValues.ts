import { DataCleaningConfig } from '../interfaces/DataMapping';
import { PropertyCleaningConfig } from '../interfaces/PropertyMapping';
import { UnitConversionType } from '../types/data';
import { formulaReferences, parseFormula, type FormulaNode } from './conversionFormula';
import { hasClasses } from './soilPropertyClasses';

/**
 * A column's conversion formula as a tree: null when there is none (the value is kept as it is),
 * 'unparsable' when the stored text is outside the formula grammar, or the conversion is COMPLEX or
 * CONDITIONAL with no formula yet. Either way an 'unparsable' column's values are not convertible.
 */
export function columnFormula(
  cfg: Pick<PropertyCleaningConfig, 'conversion_formula' | 'conversion_type'>,
): FormulaNode | 'unparsable' | null {
  const trimmed = cfg.conversion_formula?.trim();
  if (!trimmed) {
    return cfg.conversion_type === UnitConversionType.COMPLEX || cfg.conversion_type === UnitConversionType.CONDITIONAL
      ? 'unparsable'
      : null;
  }
  try {
    return parseFormula(trimmed);
  } catch {
    return 'unparsable';
  }
}

/**
 * Whether a conversion formula uses a Reference value (`{soil_properties:…}`). A missing formula, or
 * one outside the grammar, uses none: such a conversion converts nothing.
 */
export function formulaNeedsReferenceValues(formula: string | null | undefined): boolean {
  const trimmed = formula?.trim();
  if (!trimmed) return false;
  try {
    return formulaReferences(parseFormula(trimmed)).soilProperties.length > 0;
  } catch {
    return false;
  }
}

export interface ReferenceValueNeeds {
  /** Subproperty codes of the Reference values the File's conversions need, sorted, without repeats. */
  codes: string[];
  /**
   * For each needed code a column of the File can supply, that column (its key in `property_cols`).
   * Codes no column supplies are absent: their values can only come from maps.
   */
  suppliers: Record<string, string>;
}

/**
 * Which Reference values a File needs: the union of
 * the `{soil_properties:…}` references of every mapped column's conversion. Recomputed from the
 * cleaning config each time it is built; nothing is stored on the mapping.
 *
 * A column supplies a Reference value for property P when it is mapped to P and its own conversion
 * needs no Reference value. Only one level is followed: a column that needs one is never a source,
 * so no chain or cycle can form. A categorical column holds class codes and never supplies one, nor
 * does a column whose values are not convertible. When several columns qualify, the first in mapping
 * order is used.
 */
export function referenceValueNeeds(config: DataCleaningConfig): ReferenceValueNeeds {
  const needed = new Set<string>();
  const suppliers: Record<string, string> = {};

  for (const [column, cfg] of Object.entries(config.property_cols)) {
    if (hasClasses(cfg.classes)) continue;
    const formula = columnFormula(cfg);
    if (formula === 'unparsable') continue;

    const references = formula ? formulaReferences(formula).soilProperties : [];
    references.forEach(code => needed.add(code));
    if (references.length === 0 && cfg.property_code && !(cfg.property_code in suppliers)) {
      suppliers[cfg.property_code] = column;
    }
  }

  const codes = [...needed].sort();
  return {
    codes,
    suppliers: Object.fromEntries(codes.filter(code => code in suppliers).map(code => [code, suppliers[code]!])),
  };
}
