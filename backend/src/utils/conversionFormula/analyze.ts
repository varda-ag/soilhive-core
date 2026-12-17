import { UnitConversionType } from '../../types/data';
import { METADATA_NAMES, PROCEDURE_NAMES, type FormulaNode } from './ast';
import { evaluateFormula } from './emit';

export interface FormulaReferences {
  /** subproperty codes of the Reference values the formula needs. */
  soilProperties: string[];
  metadata: string[];
  procedure: string[];
}

/** Every reference the formula makes, by namespace, sorted and without repeats. */
export function formulaReferences(tree: FormulaNode): FormulaReferences {
  const found = { soil_properties: new Set<string>(), metadata: new Set<string>(), procedure: new Set<string>() };
  const walk = (node: FormulaNode): void => {
    switch (node.kind) {
      case 'ref':
        found[node.namespace].add(node.name);
        return;
      case 'neg':
      case 'call':
        walk(node.arg);
        return;
      case 'bin':
        walk(node.left);
        walk(node.right);
        return;
      default:
        return;
    }
  };
  walk(tree);
  return {
    soilProperties: [...found.soil_properties].sort(),
    metadata: [...found.metadata].sort(),
    procedure: [...found.procedure].sort(),
  };
}

export const hasReferences = (refs: FormulaReferences): boolean =>
  refs.soilProperties.length + refs.metadata.length + refs.procedure.length > 0;

const isX = (node: FormulaNode): boolean => node.kind === 'x';
const numberOf = (node: FormulaNode): number | null => (node.kind === 'num' ? node.value : null);

/**
 * The conversion type the formula implies: `x` is IDENTITY, `x * k` (or `k * x`) is SIMPLE, any
 * reference makes it CONDITIONAL, anything else is COMPLEX. CATEGORY_MAPPING is never implied: it
 * describes a property's classes, not its formula.
 */
export function formulaType(tree: FormulaNode): UnitConversionType {
  if (isX(tree)) return UnitConversionType.IDENTITY;
  if (tree.kind === 'bin' && tree.op === '*') {
    if ((isX(tree.left) && numberOf(tree.right) !== null) || (numberOf(tree.left) !== null && isX(tree.right))) {
      return UnitConversionType.SIMPLE;
    }
  }
  return hasReferences(formulaReferences(tree)) ? UnitConversionType.CONDITIONAL : UnitConversionType.COMPLEX;
}

/**
 * The single multiplier the formula applies, for `x` and any chain of multiplications and divisions
 * of it by numbers (`x * k`, `k * x`, `x / k`, `x * 5 * 0.1`); null for anything else. The raster
 * path uses it to keep the fast scale-factor conversion where it can.
 */
export function linearFactor(tree: FormulaNode): number | null {
  if (isX(tree)) return 1;
  if (tree.kind !== 'bin') return null;
  const left = numberOf(tree.left);
  const right = numberOf(tree.right);
  if (tree.op === '*' && right !== null) {
    const inner = linearFactor(tree.left);
    return inner === null ? null : inner * right;
  }
  if (tree.op === '*' && left !== null) {
    const inner = linearFactor(tree.right);
    return inner === null ? null : left * inner;
  }
  if (tree.op === '/' && right !== null && right !== 0) {
    const inner = linearFactor(tree.left);
    return inner === null ? null : inner / right;
  }
  return null;
}

/**
 * The formula with each `metadata` and `procedure` reference replaced by the number `value` gives
 * for it, and every part that no longer depends on `x` worked out, so `x / ({metadata:depth} * 10)`
 * with a depth of 5 becomes `x / 50`. Null when a reference has no value, or a part works out to
 * nothing (`x / (depth - 5)` with a depth of 5): every value would then be undefined.
 *
 * A soil property Reference value (`{soil_properties:…}`) differs from one value to the next, like `x`, so it is
 * kept as it is, and so is every part that depends on it: `value` is never asked for one.
 */
export function bindConstants(tree: FormulaNode, value: (ref: Extract<FormulaNode, { kind: 'ref' }>) => number | null): FormulaNode | null {
  let undefinedPart = false;
  const hasX = (node: FormulaNode): boolean => {
    switch (node.kind) {
      case 'x':
        return true;
      case 'ref':
        return node.namespace === 'soil_properties';
      case 'neg':
      case 'call':
        return hasX(node.arg);
      case 'bin':
        return hasX(node.left) || hasX(node.right);
      default:
        return false;
    }
  };
  const fold = (node: FormulaNode): FormulaNode => {
    if (!hasX(node)) {
      const result = evaluateFormula(node, input => (input.kind === 'ref' ? value(input) : null));
      if (result === null || !Number.isFinite(result)) {
        undefinedPart = true;
        return node;
      }
      return { kind: 'num', value: result };
    }
    switch (node.kind) {
      case 'neg':
      case 'call':
        return { ...node, arg: fold(node.arg) };
      case 'bin': {
        const folded = { ...node, left: fold(node.left), right: fold(node.right) };
        // A divisor that works out to 0 leaves the division, and so the formula, with no result for any x
        if (folded.op === '/' && folded.right.kind === 'num' && folded.right.value === 0) undefinedPart = true;
        return folded;
      }
      default:
        return node;
    }
  };
  const folded = fold(tree);
  return undefinedPart ? null : folded;
}

/**
 * Problems with the names a formula references: `metadata` and `procedure` names outside the
 * allowed lists, and soil property codes `knownSoilProperty` rejects (exact, case-sensitive).
 */
export function validateReferences(refs: FormulaReferences, knownSoilProperty: (code: string) => boolean): string[] {
  const problems: string[] = [];
  for (const code of refs.soilProperties) {
    if (!knownSoilProperty(code)) problems.push(`unknown soil property '${code}'`);
  }
  for (const name of refs.metadata) {
    if (!(METADATA_NAMES as readonly string[]).includes(name)) {
      problems.push(`unknown metadata '${name}', expected one of ${METADATA_NAMES.join(', ')}`);
    }
  }
  for (const name of refs.procedure) {
    if (!(PROCEDURE_NAMES as readonly string[]).includes(name)) {
      problems.push(`unknown procedure field '${name}', expected one of ${PROCEDURE_NAMES.join(', ')}`);
    }
  }
  return problems;
}
