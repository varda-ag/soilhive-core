import { describe, it, expect, afterEach, jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { syncVocabularies, ADVISORY_LOCK_KEY } from '../../src/scripts/syncVocabularies';
import { getDataSource } from '../../src/utils/data-source';
import { addCategory, addLicense, addSoilProperty, addUnitConversion } from '../../src/utils/mock';
import LicenseEntity from '../../src/entities/License';
import SoilPropertyEntity from '../../src/entities/SoilProperty';
import UnitConversionEntity from '../../src/entities/UnitConversion';
import { JsonStorage } from '../../src/entities/JsonStorage';
import { log } from '../../src/utils/logger';

const DEFAULT_CSVS: Record<string, string> = {
  '6-license_options.csv': 'License,License full name,Description,Documentation\n',
  '4f-soil-property-category-table.csv': 'category_name,category_acronym,description\nChemical,chem,Chemical properties\n',
  '4c-soil-property-vocabulary-table.csv': 'Property,property_Code,subproperty,subproperty_code,standard_unit,Classification,Description\n',
  '4e-analytical-methodology-table.csv':
    'sample_pretreatment,laboratory_method,extractant_concentration,extraction_ratio,extraction_base,measurement_procedure,limit_of_detection\n',
  '5b-conversion-rules-table.csv':
    'property_name,subproperty_code,original_unit,original_unit_QUDT_URI,standard_unit_QUDT_URI,conversion_type,formula,notes\n',
  '4g-soil-property-classes-table.csv': 'property_code,code,label,aliases\n',
};

const tempDirs: string[] = [];

/** Writes all the CSVs (defaults, unless overridden) to a scratch dir and points the sync at it. */
const useVocabDataDir = (overrides: Partial<Record<string, string>> = {}): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocab-sync-'));
  for (const [fileName, defaultContent] of Object.entries(DEFAULT_CSVS)) {
    fs.writeFileSync(path.join(dir, fileName), overrides[fileName] ?? defaultContent);
  }
  process.env['VOCAB_DATA_MODEL_DIR'] = dir;
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  delete process.env['VOCAB_DATA_MODEL_DIR'];
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('syncVocabularies - data safety', () => {
  it('leaves a row untouched, byte-for-byte, when it is no longer in the CSV', async () => {
    const license = await addLicense('Pre-existing License');
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('Pre-existing Property', category.id);

    useVocabDataDir();

    await syncVocabularies();

    const dataSource = await getDataSource();
    const reloadedLicense = await dataSource.getRepository(LicenseEntity).findOneByOrFail({ id: license.id });
    const reloadedProperty = await dataSource.getRepository(SoilPropertyEntity).findOneByOrFail({ id: property.id });

    expect(reloadedLicense).toEqual(license);
    expect(reloadedProperty).toEqual(property);
  });

  it('leaves an FK-referenced row and its referencing rows intact when the property drops out of the CSV', async () => {
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('Referenced Property', category.id);
    const conversion = await addUnitConversion(property.id, 'test_unit');

    useVocabDataDir();

    await syncVocabularies();

    const dataSource = await getDataSource();
    const reloadedProperty = await dataSource.getRepository(SoilPropertyEntity).findOneByOrFail({ id: property.id });
    const reloadedConversion = await dataSource.getRepository(UnitConversionEntity).findOneByOrFail({ id: conversion.id });

    expect(reloadedProperty).toEqual(property);
    expect(reloadedConversion).toEqual(conversion);
    expect(reloadedConversion.property_id).toBe(property.id);
  });

  it('keeps id and slug stable when a non-identity field changes on a real re-sync', async () => {
    useVocabDataDir({
      '6-license_options.csv':
        'License,License full name,Description,Documentation\nStable License,Full Name,desc,https://example.com/v1\n',
    });
    await syncVocabularies();

    const dataSource = await getDataSource();
    const repo = dataSource.getRepository(LicenseEntity);
    const first = await repo.findOneByOrFail({ name: 'Stable License' });

    useVocabDataDir({
      '6-license_options.csv':
        'License,License full name,Description,Documentation\nStable License,Full Name V2,desc,https://example.com/v2\n',
    });
    await syncVocabularies();

    const second = await repo.findOneByOrFail({ name: 'Stable License' });
    expect(second.id).toBe(first.id);
    expect(second.slug).toBe(first.slug);
    expect(second.full_name).toBe('Full Name V2');
    expect(second.url).toBe('https://example.com/v2');
  });

  it('does not corrupt data when calls overlap — the advisory lock skips the second rather than racing it at the DB', async () => {
    useVocabDataDir({
      '6-license_options.csv':
        'License,License full name,Description,Documentation\n' +
        'Race License A,,desc,https://example.com/a\n' +
        'Race License B,,desc,https://example.com/b\n' +
        'Race License C,,desc,https://example.com/c\n',
    });

    await expect(Promise.all([syncVocabularies(), syncVocabularies()])).resolves.toBeDefined();

    const dataSource = await getDataSource();
    const licenses = await dataSource.getRepository(LicenseEntity).find();
    expect(licenses).toHaveLength(3);
    expect(new Set(licenses.map(l => l.name)).size).toBe(3);
  });

  it('does no work at all when another connection already holds the sync lock', async () => {
    useVocabDataDir({
      '6-license_options.csv': 'License,License full name,Description,Documentation\nShould Not Sync,,desc,https://example.com\n',
    });

    const dataSource = await getDataSource();
    const holder = dataSource.createQueryRunner();
    await holder.connect();
    try {
      const [{ locked }] = await holder.query('SELECT pg_try_advisory_lock($1) AS locked', [ADVISORY_LOCK_KEY]);
      expect(locked).toBe(true);

      await syncVocabularies();

      const licenses = await dataSource.getRepository(LicenseEntity).find();
      expect(licenses.map(l => l.name)).not.toContain('Should Not Sync');
      // Not even a hash write — the skip happens before any table is touched.
      const hashRow = await dataSource.getRepository(JsonStorage).findOneBy({ id: 'vocabulary-csv-hashes' });
      expect(hashRow).toBeNull();
    } finally {
      await holder.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_KEY]);
      await holder.release();
    }
  });

  it('releases the lock even when the run throws, so a later call can still sync', async () => {
    useVocabDataDir({
      '6-license_options.csv': 'License,License full name,Description,Documentation\nSurvives Throw,,desc,https://example.com\n',
      '4c-soil-property-vocabulary-table.csv': 'Property,property_Code\n"unterminated',
    });
    await expect(syncVocabularies()).rejects.toThrow();

    useVocabDataDir({
      '6-license_options.csv': 'License,License full name,Description,Documentation\nAfter Throw,,desc,https://example.com\n',
    });
    await syncVocabularies();

    const dataSource = await getDataSource();
    const licenses = await dataSource.getRepository(LicenseEntity).find();
    expect(licenses.map(l => l.name)).toContain('After Throw');
  });

  it('persists the hash of each table that succeeded even when a later table fails', async () => {
    useVocabDataDir({
      '6-license_options.csv': 'License,License full name,Description,Documentation\nSurvives Partial Failure,,desc,https://example.com\n',
      '4c-soil-property-vocabulary-table.csv': 'Property,property_Code\n"unterminated',
    });

    await expect(syncVocabularies()).rejects.toThrow();

    const dataSource = await getDataSource();
    const licenses = await dataSource.getRepository(LicenseEntity).find();
    expect(licenses.map(l => l.name)).toContain('Survives Partial Failure');

    const hashRow = await dataSource.getRepository(JsonStorage).findOneByOrFail({ id: 'vocabulary-csv-hashes' });
    const hashes = hashRow.data as Record<string, string>;
    expect(hashes['licenses']).toBeDefined();
    expect(hashes['soil_property_categories']).toBeDefined();
    // soil_properties never completed, and unit_conversions never even started.
    expect(hashes['soil_properties']).toBeUndefined();
    expect(hashes['unit_converisons']).toBeUndefined();
  });
});

describe('syncVocabularies - unit conversion formulas', () => {
  const CONVERSIONS_HEADER =
    'property_name,subproperty_code,original_unit,original_unit_QUDT_URI,standard_unit_QUDT_URI,conversion_type,formula,notes\n';

  const getConversion = async (propertyId: string, unit: string) => {
    const dataSource = await getDataSource();
    return dataSource.getRepository(UnitConversionEntity).findOneBy({ property_id: propertyId, original_unit_of_measurement: unit });
  };

  const getStoredHashes = async () => {
    const dataSource = await getDataSource();
    const row = await dataSource.getRepository(JsonStorage).findOneBy({ id: 'vocabulary-csv-hashes' });
    return (row?.data ?? {}) as Record<string, string>;
  };

  it('writes rows whose formula is valid, with references to known soil properties and allowed names', async () => {
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('Calexc', category.id);
    await addSoilProperty('BulDfine', category.id);

    useVocabDataDir({
      '5b-conversion-rules-table.csv':
        CONVERSIONS_HEADER +
        'Calcium,Calexc,cmolc/dm3,,,CONDITIONAL,x / {soil_properties:BulDfine},\n' +
        'Calcium,Calexc,mg/L,,,CONDITIONAL,x * {procedure:extraction_ratio},\n' +
        'Calcium,Calexc,log,,,COMPLEX,10^x * 0.5,\n' +
        'Calcium,Calexc,mmolc/kg,,,SIMPLE,x * 0.1,\n' +
        'Calcium,Calexc,n/core,,,CONDITIONAL,,\n',
    });
    await syncVocabularies();

    expect((await getConversion(property.id, 'cmolc/dm3'))?.conversion_formula).toBe('x / {soil_properties:BulDfine}');
    expect((await getConversion(property.id, 'mg/L'))?.conversion_formula).toBe('x * {procedure:extraction_ratio}');
    expect((await getConversion(property.id, 'log'))?.conversion_formula).toBe('10^x * 0.5');
    expect((await getConversion(property.id, 'mmolc/kg'))?.conversion_formula).toBe('x * 0.1');
    expect((await getConversion(property.id, 'n/core'))?.conversion_formula).toBeNull();
    expect((await getStoredHashes())['unit_converisons']).toBeDefined();
  });

  it.each([
    ['text outside the grammar', 'CONDITIONAL,x / BD', 'Unknown name'],
    ['an unknown soil property', 'CONDITIONAL,x / {soil_properties:BulDwhole}', "unknown soil property 'BulDwhole'"],
    ['an unknown metadata name', 'CONDITIONAL,x / {metadata:thickness}', "unknown metadata 'thickness'"],
    ['a type the formula does not imply', 'SIMPLE,x / 10', 'conversion_type is SIMPLE but the formula is COMPLEX'],
    ['an IDENTITY row with no formula', 'IDENTITY,', 'IDENTITY needs a formula'],
  ])('skips a row with %s, logs it, and does not store the hash', async (_, typeAndFormula, problem) => {
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('Calexc', category.id);
    const error = jest.spyOn(log, 'error');

    useVocabDataDir({
      '5b-conversion-rules-table.csv': `${CONVERSIONS_HEADER}Calcium,Calexc,odd,,,${typeAndFormula},\nCalcium,Calexc,%,,,IDENTITY,x,\n`,
    });
    try {
      await syncVocabularies();

      expect(await getConversion(property.id, 'odd')).toBeNull();
      expect((await getConversion(property.id, '%'))?.conversion_formula).toBe('x');
      expect((await getStoredHashes())['unit_converisons']).toBeUndefined();
      const logged = error.mock.calls.find(([message]) => String(message).includes('Unit conversions not synced'));
      expect(JSON.stringify(logged?.[1])).toContain(problem);
    } finally {
      error.mockRestore();
    }
  });

  it('does not check CATEGORY_MAPPING rows', async () => {
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('texture', category.id);

    useVocabDataDir({ '5b-conversion-rules-table.csv': `${CONVERSIONS_HEADER}Texture,texture,code 1-12,,,CATEGORY_MAPPING,x,\n` });
    await syncVocabularies();

    expect((await getConversion(property.id, 'code 1-12'))?.type).toBe('CATEGORY_MAPPING');
    expect((await getStoredHashes())['unit_converisons']).toBeDefined();
  });
});

describe('syncVocabularies - soil property classes', () => {
  const CLASSES_HEADER = 'property_code,code,label,aliases\n';

  const getClasses = async (propertyId: string) => {
    const dataSource = await getDataSource();
    return (await dataSource.getRepository(SoilPropertyEntity).findOneByOrFail({ id: propertyId })).classes;
  };

  const getStoredHashes = async () => {
    const dataSource = await getDataSource();
    const row = await dataSource.getRepository(JsonStorage).findOneBy({ id: 'vocabulary-csv-hashes' });
    return (row?.data ?? {}) as Record<string, string>;
  };

  it('stores classes keyed by code, with aliases only where given', async () => {
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('texture', category.id, 'code 1-12');

    useVocabDataDir({
      '4g-soil-property-classes-table.csv': `${CLASSES_HEADER}texture,1,Clay,\ntexture,08,Silty Loam,Silt Loam; SiL\n`,
    });
    await syncVocabularies();

    expect(await getClasses(property.id)).toEqual({
      '1': { label: 'Clay' },
      '8': { label: 'Silty Loam', aliases: ['Silt Loam', 'SiL'] },
    });
    expect((await getStoredHashes())['soil_property_classes']).toBeDefined();
  });

  it.each([
    ['a duplicate code', 'texture,1,Clay,\ntexture,1,Loam,\n'],
    ['a label shared by two codes, ignoring case and spacing', 'texture,1,Clay,\ntexture,2,Silty Clay, clay \n'],
    ['a numeric label', 'texture,1,12,\n'],
    ['a non-integer code', 'texture,1.5,Clay,\n'],
  ])('keeps the current classes when the rows have %s', async (_, rows) => {
    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('texture', category.id);
    const dataSource = await getDataSource();
    await dataSource.getRepository(SoilPropertyEntity).update(property.id, { classes: { '7': { label: 'Loam' } } });

    useVocabDataDir({ '4g-soil-property-classes-table.csv': `${CLASSES_HEADER}${rows}` });
    await syncVocabularies();

    expect(await getClasses(property.id)).toEqual({ '7': { label: 'Loam' } });
  });

  it('warns about properties where a CATEGORY_MAPPING conversion and classes disagree', async () => {
    const category = await addCategory('Existing Category');
    await addSoilProperty('mapped', category.id);
    await addSoilProperty('classed', category.id);
    const warn = jest.spyOn(log, 'warn');

    useVocabDataDir({
      '5b-conversion-rules-table.csv':
        'property_name,subproperty_code,original_unit,original_unit_QUDT_URI,standard_unit_QUDT_URI,conversion_type,formula,notes\n' +
        'Mapped,mapped,code,,,CATEGORY_MAPPING,,\n',
      '4g-soil-property-classes-table.csv': `${CLASSES_HEADER}classed,1,Clay,\n`,
    });
    try {
      await syncVocabularies();

      const calls = warn.mock.calls.map(([message, meta]) => [String(message), meta]);
      expect(calls).toContainEqual([expect.stringContaining('CATEGORY_MAPPING conversion but no classes'), { acronyms: ['mapped'] }]);
      expect(calls).toContainEqual([expect.stringContaining('classes but no CATEGORY_MAPPING conversion'), { acronyms: ['classed'] }]);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not store the hash while a row names a missing property, so it applies once the property exists', async () => {
    const classesCsv = `${CLASSES_HEADER}later_texture,1,Clay,\n`;
    useVocabDataDir({ '4g-soil-property-classes-table.csv': classesCsv });
    await syncVocabularies();
    expect((await getStoredHashes())['soil_property_classes']).toBeUndefined();

    const category = await addCategory('Existing Category');
    const property = await addSoilProperty('later_texture', category.id);
    useVocabDataDir({ '4g-soil-property-classes-table.csv': classesCsv });
    await syncVocabularies();

    expect(await getClasses(property.id)).toEqual({ '1': { label: 'Clay' } });
    expect((await getStoredHashes())['soil_property_classes']).toBeDefined();
  });
});
