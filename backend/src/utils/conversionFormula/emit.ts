import type { FormulaInput, FormulaNode } from './ast';

/** Gives the expression that supplies one input of the formula, in the target language. */
export type FormulaBinding = (input: FormulaInput) => string;

/**
 * Writes the formula as a Postgres expression of type numeric that never raises: every operation
 * that would error (division by zero, log of a value ≤ 0, a negative number to a fractional power,
 * overflow) gives NULL instead. A NULL input gives NULL. The caller treats NULL as "not convertible".
 *
 * Numbers are written as numeric, so `1/2` is 0.5 and never integer division, and `^` becomes
 * power() so Postgres's left-to-right `^` never applies.
 */
export function formulaToSql(tree: FormulaNode, bind: FormulaBinding): string {
  const emit = (node: FormulaNode): string => {
    switch (node.kind) {
      case 'num':
        return `(${String(node.value)}::numeric)`;
      case 'x':
      case 'ref':
        return `(${bind(node)})`;
      case 'neg':
        return `(-${emit(node.arg)})`;
      case 'call': {
        const a = emit(node.arg);
        switch (node.fn) {
          case 'log10':
            return `(CASE WHEN ${a} > 0 THEN log(${a}) END)`;
          case 'ln':
            return `(CASE WHEN ${a} > 0 THEN ln(${a}) END)`;
          case 'exp':
            return `(CASE WHEN ${a} > 690 THEN NULL WHEN ${a} < -690 THEN 0::numeric ELSE exp(${a}) END)`;
        }
        break;
      }
      case 'bin': {
        const a = emit(node.left);
        const b = emit(node.right);
        switch (node.op) {
          case '+':
          case '-':
          case '*':
            return `(${a} ${node.op} ${b})`;
          case '/':
            return `(${a} / NULLIF(${b}, 0))`;
          case '^':
            // Results beyond 1e±300 are NULL / 0 rather than an overflow error.
            return `(CASE
              WHEN ${a} = 0 AND ${b} < 0 THEN NULL
              WHEN ${a} < 0 AND ${b} <> trunc(${b}) THEN NULL
              WHEN ${a} <> 0 AND ${b} * log(abs(${a})) > 300 THEN NULL
              WHEN ${a} <> 0 AND ${b} * log(abs(${a})) < -300 THEN 0::numeric
              ELSE power(${a}, ${b})
            END)`;
        }
      }
    }
    throw new Error(`Unhandled formula node ${JSON.stringify(node)}`);
  };
  return emit(tree);
}

/**
 * Writes the formula as a numpy expression for gdal_calc. The binding should hand over float64
 * arrays (`A.astype(numpy.float64)`), so integer bands never hit integer-power or integer-division
 * rules. Operations that are undefined give NaN rather than a warning-free garbage value; wrap the
 * result with numpyCalcExpression to turn NaN and ±Inf into no data.
 */
export function formulaToNumpy(tree: FormulaNode, bind: FormulaBinding): string {
  const emit = (node: FormulaNode): string => {
    switch (node.kind) {
      case 'num':
        return `(${String(node.value)})`;
      case 'x':
      case 'ref':
        return `(${bind(node)})`;
      case 'neg':
        return `(-${emit(node.arg)})`;
      case 'call': {
        const a = emit(node.arg);
        switch (node.fn) {
          case 'log10':
            return `numpy.log10(numpy.where(${a} > 0, ${a}, numpy.nan))`;
          case 'ln':
            return `numpy.log(numpy.where(${a} > 0, ${a}, numpy.nan))`;
          case 'exp':
            return `numpy.where(${a} > 690, numpy.nan, numpy.exp(numpy.minimum(${a}, 690)))`;
        }
        break;
      }
      case 'bin': {
        const a = emit(node.left);
        const b = emit(node.right);
        switch (node.op) {
          case '+':
          case '-':
          case '*':
            return `(${a} ${node.op} ${b})`;
          case '/':
            return `numpy.where(${b} != 0, ${a} / numpy.where(${b} != 0, ${b}, 1.0), numpy.nan)`;
          case '^':
            return `numpy.power(numpy.asarray(${a}, dtype=numpy.float64), ${b})`;
        }
      }
    }
    throw new Error(`Unhandled formula node ${JSON.stringify(node)}`);
  };
  return emit(tree);
}

/** The full gdal_calc `--calc` for a formula: its value where finite, `nodata` where NaN or ±Inf. */
export function numpyCalcExpression(tree: FormulaNode, bind: FormulaBinding, nodata: number): string {
  return `(lambda v: numpy.where(numpy.isfinite(v), v, ${String(nodata)}))(${formulaToNumpy(tree, bind)})`;
}

/**
 * Evaluates the formula in JS with the same rules as the SQL: null wherever the SQL gives NULL.
 * For tests and for checking a formula on sample values; never used to convert stored data.
 */
export function evaluateFormula(tree: FormulaNode, value: (input: FormulaInput) => number | null): number | null {
  const ev = (node: FormulaNode): number | null => {
    switch (node.kind) {
      case 'num':
        return node.value;
      case 'x':
      case 'ref':
        return value(node);
      case 'neg': {
        const a = ev(node.arg);
        return a === null ? null : -a;
      }
      case 'call': {
        const a = ev(node.arg);
        if (a === null) return null;
        if (node.fn === 'log10') return a > 0 ? Math.log10(a) : null;
        if (node.fn === 'ln') return a > 0 ? Math.log(a) : null;
        if (a > 690) return null;
        return a < -690 ? 0 : Math.exp(a);
      }
      case 'bin': {
        const a = ev(node.left);
        const b = ev(node.right);
        if (a === null || b === null) return null;
        switch (node.op) {
          case '+':
            return a + b;
          case '-':
            return a - b;
          case '*':
            return a * b;
          case '/':
            return b === 0 ? null : a / b;
          case '^': {
            if (a === 0 && b < 0) return null;
            if (a < 0 && b !== Math.trunc(b)) return null;
            if (a !== 0 && b * Math.log10(Math.abs(a)) > 300) return null;
            if (a !== 0 && b * Math.log10(Math.abs(a)) < -300) return 0;
            return Math.pow(a, b);
          }
        }
      }
    }
    throw new Error(`Unhandled formula node ${JSON.stringify(node)}`);
  };
  return ev(tree);
}
