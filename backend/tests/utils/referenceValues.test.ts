import { describe, it, expect } from '@jest/globals';
import { columnFormula, formulaNeedsReferenceValues, referenceValueNeeds } from '../../src/utils/referenceValues';
import { DataCleaningConfig } from '../../src/interfaces/DataMapping';
import { PropertyCleaningConfig } from '../../src/interfaces/PropertyMapping';
import { UnitConversionType } from '../../src/types/data';

const config = (cols: Record<string, Partial<PropertyCleaningConfig>>): DataCleaningConfig =>
  ({
    metadata_cols: {},
    property_cols: Object.fromEntries(Object.entries(cols).map(([col, cfg]) => [col, { property_id: `${col}-id`, ...cfg }])),
  }) as DataCleaningConfig;

describe('columnFormula', () => {
  it('gives null with no formula, unless the conversion needs one', () => {
    expect(columnFormula({})).toBeNull();
    expect(columnFormula({ conversion_formula: ' ', conversion_type: UnitConversionType.SIMPLE })).toBeNull();
    expect(columnFormula({ conversion_type: UnitConversionType.COMPLEX })).toBe('unparsable');
    expect(columnFormula({ conversion_formula: '', conversion_type: UnitConversionType.CONDITIONAL })).toBe('unparsable');
  });

  it('parses a formula, and gives unparsable for one outside the grammar', () => {
    expect(columnFormula({ conversion_formula: 'x * 10' })).toEqual({
      kind: 'bin',
      op: '*',
      left: { kind: 'x' },
      right: { kind: 'num', value: 10 },
    });
    expect(columnFormula({ conversion_formula: 'x / BD' })).toBe('unparsable');
  });
});

describe('referenceValueNeeds', () => {
  it('needs nothing when no conversion references a soil property', () => {
    expect(
      referenceValueNeeds(
        config({
          oc: { property_code: 'Carorg', conversion_formula: 'x * 10' },
          awc: { property_code: 'Avavol', conversion_formula: 'x / {metadata:depth}' },
        }),
      ),
    ).toEqual({ codes: [], suppliers: {} });
  });

  it('collects every referenced property, sorted and without repeats', () => {
    const needs = referenceValueNeeds(
      config({
        ocs: { property_code: 'Carorgstock', conversion_formula: 'x * {soil_properties:BulDfine} * (1 - {soil_properties:cfvo}/100)' },
        caco3: { property_code: 'CCtot', conversion_formula: 'x * 100 / ({soil_properties:BulDfine} * {metadata:depth})' },
      }),
    );
    expect(needs.codes).toEqual(['BulDfine', 'cfvo']);
    expect(needs.suppliers).toEqual({});
  });

  it('takes the first column mapped to a needed property whose own conversion needs no Reference value', () => {
    const needs = referenceValueNeeds(
      config({
        ocs: { property_code: 'Carorgstock', conversion_formula: 'x * {soil_properties:BulDfine} * {metadata:depth} * 0.1' },
        // Its own conversion needs a Reference value: never a source, even listed first
        bd_derived: { property_code: 'BulDfine', conversion_formula: 'x / {soil_properties:cfvo}' },
        bd_lab: { property_code: 'BulDfine', conversion_formula: 'x * 0.001' },
        bd_field: { property_code: 'BulDfine' },
      }),
    );
    expect(needs.codes).toEqual(['BulDfine', 'cfvo']);
    expect(needs.suppliers).toEqual({ BulDfine: 'bd_lab' });
  });

  it('never takes a categorical column or one whose values are not convertible', () => {
    const needs = referenceValueNeeds(
      config({
        ocs: { property_code: 'Carorgstock', conversion_formula: 'x * {soil_properties:BulDfine}' },
        bd_classes: { property_code: 'BulDfine', classes: { '1': { label: 'Low' } } },
        bd_stale: { property_code: 'BulDfine', conversion_type: UnitConversionType.COMPLEX },
        bd_broken: { property_code: 'BulDfine', conversion_formula: 'x / BD' },
      }),
    );
    expect(needs).toEqual({ codes: ['BulDfine'], suppliers: {} });
  });

  it('lists only suppliers of needed properties', () => {
    const needs = referenceValueNeeds(
      config({
        ocs: { property_code: 'Carorgstock', conversion_formula: 'x * {soil_properties:BulDfine}' },
        bd: { property_code: 'BulDfine' },
        ph: { property_code: 'PHH2O' },
      }),
    );
    expect(needs.suppliers).toEqual({ BulDfine: 'bd' });
  });
});

describe('formulaNeedsReferenceValues', () => {
  it('is true only for a formula that parses and names a soil property', () => {
    expect(formulaNeedsReferenceValues('x / {soil_properties:BulDfine}')).toBe(true);
    expect(formulaNeedsReferenceValues('x / {metadata:depth}')).toBe(false);
    expect(formulaNeedsReferenceValues('x * 10')).toBe(false);
    expect(formulaNeedsReferenceValues('x / BD')).toBe(false);
    expect(formulaNeedsReferenceValues('')).toBe(false);
    expect(formulaNeedsReferenceValues(null)).toBe(false);
  });
});
