import { describe, it, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { parse as parseCsv } from 'csv-parse/sync';
import {
  bindConstants,
  evaluateFormula,
  FormulaError,
  formulaReferences,
  formulaToNumpy,
  formulaToSql,
  formulaType,
  linearFactor,
  numpyCalcExpression,
  parseFormula,
  validateReferences,
  type FormulaInput,
  type FormulaNode,
} from '../../src/utils/conversionFormula';
import { UnitConversionType } from '../../src/types/data';
import { getDataSource } from '../../src/utils/data-source';

const CSV_PATH = path.join(__dirname, '../../docs/data-model/5b-conversion-rules-table.csv');

/** Every non-empty formula in the conversion table, with the type the CSV gives it. */
const csvFormulas = (): { code: string; unit: string; formula: string; type: string }[] =>
  (parseCsv(fs.readFileSync(CSV_PATH, 'utf8'), { columns: true, bom: true, skip_empty_lines: true }) as Record<string, string>[])
    .filter(row => row['formula']?.trim())
    .map(row => ({
      code: row['subproperty_code']!,
      unit: row['original_unit']!,
      formula: row['formula']!.trim(),
      type: row['conversion_type']!.trim(),
    }));

const ev = (formula: string, x: number, refs: Record<string, number | null> = {}): number | null =>
  evaluateFormula(parseFormula(formula), input => (input.kind === 'x' ? x : (refs[`${input.namespace}:${input.name}`] ?? null)));

describe('conversionFormula', () => {
  describe('parseFormula', () => {
    it('gives -x^2 as -(x^2) and 2^3^2 as 2^9', () => {
      expect(ev('-x^2', 3)).toBe(-9);
      expect(ev('2^3^2', 0)).toBe(512);
      expect(ev('2^-1', 0)).toBe(0.5);
    });

    it('applies * and / before + and -, left to right', () => {
      expect(ev('1 + x * 2 - 6 / 3', 5)).toBe(9);
      expect(ev('x / 2 / 5', 100)).toBe(10);
    });

    it('reads numbers with a decimal point or an exponent', () => {
      expect(ev('x * .5', 4)).toBe(2);
      expect(ev('x * 1e-3', 2000)).toBe(2);
      expect(ev('10^x * 0.041667', 2)).toBeCloseTo(4.1667, 6);
    });

    it('reads references in every namespace', () => {
      const tree = parseFormula('x * 100 / ({soil_properties:BulDfine} * {metadata:depth}) * {procedure:extraction_ratio}');
      expect(formulaReferences(tree)).toEqual({ soilProperties: ['BulDfine'], metadata: ['depth'], procedure: ['extraction_ratio'] });
    });

    it.each([
      ['an unknown function', 'sqrt(x)', 'Unknown name'],
      ['a bare name', 'x / BD', 'Unknown name'],
      ['an unknown namespace', 'x / {soil:BulDfine}', 'Unknown namespace'],
      ['a malformed reference', 'x / {soil_properties BulDfine}', 'Malformed reference'],
      ['an unclosed parenthesis', '(x + 1', "Expected ')'"],
      ['a trailing operator', 'x *', 'Unexpected end'],
      ['text after the formula', 'x 2', 'Unexpected text'],
      ['a comparison', 'x > 1', "Unexpected character '>'"],
      ['an empty formula', '  ', 'Unexpected end'],
    ])('rejects %s', (_, formula, message) => {
      expect(() => parseFormula(formula)).toThrow(FormulaError);
      expect(() => parseFormula(formula)).toThrow(message);
    });

    it('parses every formula in the conversion table', () => {
      for (const { formula } of csvFormulas()) {
        expect(() => parseFormula(formula)).not.toThrow();
      }
    });
  });

  describe('formulaType', () => {
    it.each([
      ['x', UnitConversionType.IDENTITY],
      ['x * 10', UnitConversionType.SIMPLE],
      ['0.1 * x', UnitConversionType.SIMPLE],
      ['x / 10', UnitConversionType.COMPLEX],
      ['10^x * 0.041667', UnitConversionType.COMPLEX],
      ['x / {soil_properties:BulDfine}', UnitConversionType.CONDITIONAL],
      ['x / {metadata:depth}', UnitConversionType.CONDITIONAL],
    ])('gives %s the type %s', (formula, type) => {
      expect(formulaType(parseFormula(formula))).toBe(type);
    });

    it('agrees with the type of every row in the conversion table', () => {
      for (const { code, unit, formula, type } of csvFormulas()) {
        if (type === UnitConversionType.CATEGORY_MAPPING) continue;
        expect({ code, unit, type: formulaType(parseFormula(formula)) }).toEqual({ code, unit, type });
      }
    });
  });

  describe('linearFactor', () => {
    it.each([
      ['x', 1],
      ['x * 0.01', 0.01],
      ['100 * x', 100],
      ['x / 4', 0.25],
      ['x / 0', null],
      ['x * 2 + 1', null],
      ['10^x', null],
      ['x * 5 * 0.5', 2.5],
      ['x / 5 / 2', 0.1],
      ['2 * (x * 3)', 6],
      ['x * x', null],
      ['x * {metadata:depth}', null],
    ])('gives %s the factor %s', (formula, factor) => {
      expect(linearFactor(parseFormula(formula))).toBe(factor);
    });
  });

  describe('bindConstants', () => {
    const bind = (formula: string, values: Record<string, number | null>) =>
      bindConstants(parseFormula(formula), ref => values[`${ref.namespace}:${ref.name}`] ?? null);

    it('works out the parts that no longer depend on x', () => {
      expect(linearFactor(bind('x / ({metadata:depth} * 10)', { 'metadata:depth': 5 })!)).toBe(0.02);
      expect(linearFactor(bind('x * {metadata:depth} * 0.1', { 'metadata:depth': 30 })!)).toBeCloseTo(3, 12);
      expect(linearFactor(bind('x * {procedure:extraction_ratio}', { 'procedure:extraction_ratio': 2.5 })!)).toBe(2.5);
    });

    it('keeps the parts that depend on x', () => {
      const bound = bind('10^x * {metadata:depth}', { 'metadata:depth': 2 })!;
      expect(linearFactor(bound)).toBeNull();
      expect(evaluateFormula(bound, () => 1)).toBe(20);
    });

    it('keeps Reference values, and the parts that depend on them, as they are', () => {
      const bound = bind('x / ({soil_properties:BulDfine} * {metadata:depth})', { 'metadata:depth': 5 })!;
      expect(formulaReferences(bound)).toEqual({ soilProperties: ['BulDfine'], metadata: [], procedure: [] });
      expect(evaluateFormula(bound, input => (input.kind === 'x' ? 10 : 2))).toBe(1);
    });

    it('gives null when a reference has no value or a part is undefined', () => {
      expect(bind('x / {metadata:depth}', {})).toBeNull();
      expect(bind('x / ({metadata:depth} - 5)', { 'metadata:depth': 5 })).toBeNull();
      expect(bind('x * log10({metadata:depth})', { 'metadata:depth': 0 })).toBeNull();
    });
  });

  describe('validateReferences', () => {
    it('reports unknown soil properties, metadata and procedure fields', () => {
      const refs = formulaReferences(parseFormula('x * {soil_properties:BulDwhole} * {metadata:thickness} * {procedure:ratio}'));
      expect(validateReferences(refs, code => code === 'BulDfine')).toEqual([
        "unknown soil property 'BulDwhole'",
        "unknown metadata 'thickness', expected one of depth, area",
        "unknown procedure field 'ratio', expected one of extraction_ratio",
      ]);
    });

    it('matches soil property codes exactly, case included', () => {
      const refs = formulaReferences(parseFormula('x / {soil_properties:buldfine}'));
      expect(validateReferences(refs, code => code === 'BulDfine')).toEqual(["unknown soil property 'buldfine'"]);
    });
  });

  describe('evaluateFormula', () => {
    it('gives null where the value is undefined, never NaN or Infinity', () => {
      expect(ev('x / {soil_properties:BulDfine}', 5, { 'soil_properties:BulDfine': 0 })).toBeNull();
      expect(ev('log10(x)', 0)).toBeNull();
      expect(ev('ln(x)', -1)).toBeNull();
      expect(ev('x^0.5', -4)).toBeNull();
      expect(ev('0^x', -1)).toBeNull();
      expect(ev('10^x', 400)).toBeNull();
      expect(ev('exp(x)', 1000)).toBeNull();
      expect(ev('x / {soil_properties:BulDfine}', 5)).toBeNull();
    });

    it('keeps negative values the formula is defined for', () => {
      expect(ev('10^x * 0.041667', -1)).toBeCloseTo(0.0041667, 8);
      expect(ev('(-x)^3', 2)).toBe(-8);
    });
  });

  describe('formulaToNumpy', () => {
    it('casts inputs through the binding and guards division and logs', () => {
      const bind = (input: FormulaInput) => (input.kind === 'x' ? 'A' : 'B');
      expect(formulaToNumpy(parseFormula('x / {soil_properties:BulDfine}'), bind)).toBe(
        'numpy.where((B) != 0, (A) / numpy.where((B) != 0, (B), 1.0), numpy.nan)',
      );
      expect(formulaToNumpy(parseFormula('log10(x)'), bind)).toBe('numpy.log10(numpy.where((A) > 0, (A), numpy.nan))');
      expect(numpyCalcExpression(parseFormula('x'), bind, -9999)).toBe('(lambda v: numpy.where(numpy.isfinite(v), v, -9999))((A))');
    });
  });

  describe('formulaToSql', () => {
    const INPUTS = [-1000, -2.5, -1, -0.5, 0, 0.001, 0.5, 1, 2, 7.25, 100, 400, 1e6];

    /** Runs one formula over many inputs in Postgres and compares with evaluateFormula. */
    const compareWithPostgres = async (tree: FormulaNode, refValues: number[]): Promise<void> => {
      const dataSource = await getDataSource();
      const cases: { x: number; r: number | null }[] = [];
      for (const x of INPUTS) for (const r of [...refValues, null]) cases.push({ x, r });

      const sql = formulaToSql(tree, input => (input.kind === 'x' ? 'c.x' : 'c.r'));
      const rows: { i: number; v: string | null }[] = await dataSource.query(
        `SELECT c.i, (${sql})::text AS v
         FROM unnest($1::numeric[], $2::numeric[]) WITH ORDINALITY AS c(x, r, i)
         ORDER BY c.i`,
        [cases.map(c => c.x), cases.map(c => c.r)],
      );

      rows.forEach((row, index) => {
        const { x, r } = cases[index]!;
        const expected = evaluateFormula(tree, input => (input.kind === 'x' ? x : r));
        if (expected === null) {
          expect({ x, r, v: row.v }).toEqual({ x, r, v: null });
        } else {
          expect(row.v).not.toBeNull();
          const actual = Number(row.v);
          const tolerance = Math.max(1e-9, Math.abs(expected) * 1e-9);
          expect({ x, r, close: Math.abs(actual - expected) <= tolerance }).toEqual({ x, r, close: true });
        }
      });
    };

    it('never raises in Postgres and agrees with evaluateFormula, for every formula in the conversion table', async () => {
      const seen = new Set<string>();
      for (const { formula } of csvFormulas()) {
        if (seen.has(formula)) continue;
        seen.add(formula);
        await compareWithPostgres(parseFormula(formula), [0, 0.8, 1.35, 30]);
      }
    });

    it.each(['x^0.5', '0^x', '(-x)^x', 'exp(x)', 'ln(x) / log10(x)', '1 / 2 * x', '2^3^x'])(
      'never raises in Postgres and agrees with evaluateFormula for %s',
      async formula => {
        await compareWithPostgres(parseFormula(formula), [0]);
      },
    );

    it('writes numbers as numeric, so 1/2 is not integer division', async () => {
      const dataSource = await getDataSource();
      const [{ v }] = await dataSource.query(`SELECT (${formulaToSql(parseFormula('1/2'), () => 'NULL')})::text AS v`);
      expect(Number(v)).toBe(0.5);
    });
  });
});
