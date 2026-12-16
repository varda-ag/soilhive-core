/**
 * The tree a unit conversion formula parses into (docs/backend/conversion-formulas-plan.md).
 *
 * `x` is the value being converted, in the original unit. A reference names another input the
 * formula needs: a Reference value (`soil_properties`), a fact about the sample (`metadata`) or a
 * field of the procedure mapped to the column (`procedure`).
 */

export const NAMESPACES = ['soil_properties', 'metadata', 'procedure'] as const;
export type Namespace = (typeof NAMESPACES)[number];

/** Names allowed in the `metadata` and `procedure` namespaces. Soil properties are checked against the vocabulary. */
export const METADATA_NAMES = ['depth', 'area'] as const;
export const PROCEDURE_NAMES = ['extraction_ratio'] as const;

export const FUNCTIONS = ['log10', 'ln', 'exp'] as const;
export type FunctionName = (typeof FUNCTIONS)[number];

export type BinaryOperator = '+' | '-' | '*' | '/' | '^';

export type FormulaNode =
  | { kind: 'num'; value: number }
  | { kind: 'x' }
  | { kind: 'ref'; namespace: Namespace; name: string }
  | { kind: 'neg'; arg: FormulaNode }
  | { kind: 'bin'; op: BinaryOperator; left: FormulaNode; right: FormulaNode }
  | { kind: 'call'; fn: FunctionName; arg: FormulaNode };

/** A leaf a caller supplies a value for: the converted value or one reference. */
export type FormulaInput = Extract<FormulaNode, { kind: 'x' } | { kind: 'ref' }>;

export class FormulaError extends Error {
  /** 0-based offset into the formula text where the problem was found. */
  readonly position: number;

  constructor(message: string, position: number) {
    super(`${message} (at position ${position})`);
    this.name = 'FormulaError';
    this.position = position;
  }
}
