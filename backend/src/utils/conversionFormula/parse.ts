import { FormulaError, FUNCTIONS, NAMESPACES, type FormulaNode, type FunctionName, type Namespace } from './ast';

type Token =
  | { type: 'num'; value: number; pos: number }
  | { type: 'ident'; value: string; pos: number }
  | { type: 'ref'; namespace: string; name: string; pos: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' | '(' | ')'; pos: number }
  | { type: 'end'; pos: number };

const NUMBER_RE = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/y;
const REF_RE = /\{\s*([A-Za-z_]+)\s*:\s*([A-Za-z0-9_]+)\s*\}/y;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ('+-*/^()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch as '+' | '-' | '*' | '/' | '^' | '(' | ')', pos: i });
      i++;
      continue;
    }
    if (ch === '{') {
      REF_RE.lastIndex = i;
      const match = REF_RE.exec(text);
      if (!match) throw new FormulaError('Malformed reference, expected {namespace:name}', i);
      tokens.push({ type: 'ref', namespace: match[1]!, name: match[2]!, pos: i });
      i = REF_RE.lastIndex;
      continue;
    }
    NUMBER_RE.lastIndex = i;
    const num = NUMBER_RE.exec(text);
    if (num) {
      tokens.push({ type: 'num', value: Number(num[0]), pos: i });
      i = NUMBER_RE.lastIndex;
      continue;
    }
    IDENT_RE.lastIndex = i;
    const ident = IDENT_RE.exec(text);
    if (ident) {
      tokens.push({ type: 'ident', value: ident[0], pos: i });
      i = IDENT_RE.lastIndex;
      continue;
    }
    throw new FormulaError(`Unexpected character '${ch}'`, i);
  }
  tokens.push({ type: 'end', pos: text.length });
  return tokens;
}

/**
 * Parses a unit conversion formula.
 *
 * ```
 * expr  := term (('+' | '-') term)*
 * term  := unary (('*' | '/') unary)*
 * unary := '-' unary | power
 * power := atom ('^' unary)?          -- right-associative; -x^2 is -(x^2), 2^3^2 is 2^9
 * atom  := number | 'x' | '{' namespace ':' name '}' | func '(' expr ')' | '(' expr ')'
 * ```
 *
 * Throws FormulaError on anything outside the grammar. Names inside `metadata` and `procedure`
 * are not checked here, nor soil property codes: see validateReferences.
 */
export function parseFormula(text: string): FormulaNode {
  const tokens = tokenize(text);
  let index = 0;
  const peek = (): Token => tokens[index]!;
  const next = (): Token => tokens[index++]!;
  const isOp = (token: Token, value: string): boolean => token.type === 'op' && token.value === value;

  const expect = (value: string): void => {
    const token = next();
    if (!isOp(token, value)) throw new FormulaError(`Expected '${value}'`, token.pos);
  };

  const parseExpr = (): FormulaNode => {
    let left = parseTerm();
    while (isOp(peek(), '+') || isOp(peek(), '-')) {
      const op = (next() as { value: '+' | '-' }).value;
      left = { kind: 'bin', op, left, right: parseTerm() };
    }
    return left;
  };

  const parseTerm = (): FormulaNode => {
    let left = parseUnary();
    while (isOp(peek(), '*') || isOp(peek(), '/')) {
      const op = (next() as { value: '*' | '/' }).value;
      left = { kind: 'bin', op, left, right: parseUnary() };
    }
    return left;
  };

  const parseUnary = (): FormulaNode => {
    if (isOp(peek(), '-')) {
      next();
      return { kind: 'neg', arg: parseUnary() };
    }
    return parsePower();
  };

  const parsePower = (): FormulaNode => {
    const base = parseAtom();
    if (isOp(peek(), '^')) {
      next();
      return { kind: 'bin', op: '^', left: base, right: parseUnary() };
    }
    return base;
  };

  const parseAtom = (): FormulaNode => {
    const token = next();
    switch (token.type) {
      case 'num':
        return { kind: 'num', value: token.value };
      case 'ref':
        if (!(NAMESPACES as readonly string[]).includes(token.namespace)) {
          throw new FormulaError(`Unknown namespace '${token.namespace}', expected one of ${NAMESPACES.join(', ')}`, token.pos);
        }
        return { kind: 'ref', namespace: token.namespace as Namespace, name: token.name };
      case 'ident': {
        if (token.value === 'x') return { kind: 'x' };
        if ((FUNCTIONS as readonly string[]).includes(token.value)) {
          expect('(');
          const arg = parseExpr();
          expect(')');
          return { kind: 'call', fn: token.value as FunctionName, arg };
        }
        throw new FormulaError(`Unknown name '${token.value}': write references as {namespace:name}`, token.pos);
      }
      case 'op':
        if (token.value === '(') {
          const inner = parseExpr();
          expect(')');
          return inner;
        }
        throw new FormulaError(`Unexpected '${token.value}'`, token.pos);
      case 'end':
        throw new FormulaError('Unexpected end of formula', token.pos);
    }
  };

  const tree = parseExpr();
  const trailing = peek();
  if (trailing.type !== 'end') throw new FormulaError('Unexpected text after the formula', trailing.pos);
  return tree;
}
