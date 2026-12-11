import jsep from 'jsep'
import { addDays, bmi, daysBetween, estimatedDueDate, gestationalAge } from '@/clinical/obstetric'

/**
 * CSP-safe expression evaluator: jsep (no eval/new Function) + whitelist interpreter.
 * Only allowed AST nodes and curated `$fn.*` calls run; rules are enforced in the walkers below.
 */

export class ExprError extends Error {
  readonly code = 'EXPR'
  constructor(message: string) {
    super(`Expression rejected: ${message}`)
    this.name = 'ExprError'
  }
}

/** jsep AST node (loosely typed for the interpreter; jsep never produces executable code). */
interface Node {
  type: string
  [k: string]: unknown
}

export type Scope = Record<string, unknown>

const MAX_DEPTH = 48
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Parses an expression once (cacheable). Throws ExprError if syntax is invalid. */
export function parseExpr(src: string): Node {
  try {
    return jsep(src)
  } catch (e) {
    throw new ExprError(`invalid syntax (${e instanceof Error ? e.message : String(e)})`)
  }
}

/** Evaluates an expression (source or pre-parsed AST) in a whitelist-root scope. */
export function evalExpr(src: string | Node, scope: Scope): unknown {
  const ast = typeof src === 'string' ? parseExpr(src) : src
  return walk(ast, scope, 0)
}

/**
 * Root identifiers an expression reads, without evaluating. Same node whitelist as `evalExpr`.
 * Walks every branch so a typo behind `false &&` is caught before a signed clinical rule ships.
 */
export function expressionIdentifiers(src: string | Node): string[] {
  const ast = typeof src === 'string' ? parseExpr(src) : src
  const names = new Set<string>()
  collect(ast, names, 0)
  return [...names]
}

function collect(node: Node, names: Set<string>, depth: number): void {
  if (depth > MAX_DEPTH) throw new ExprError('maximum depth exceeded')
  const next = (n: Node) => collect(n, names, depth + 1)
  switch (node.type) {
    case 'Literal':
      return
    case 'Identifier':
      names.add(node.name as string)
      return
    case 'MemberExpression':
      next(node.object as Node)
      // A non-computed property is a KEY, not a name to resolve — `$fn.round` reads `$fn` only.
      if (node.computed) next(node.property as Node)
      return
    case 'CallExpression':
      next(node.callee as Node)
      for (const a of node.arguments as Node[]) next(a)
      return
    case 'UnaryExpression':
      next(node.argument as Node)
      return
    case 'BinaryExpression':
    case 'LogicalExpression':
      next(node.left as Node)
      next(node.right as Node)
      return
    case 'ConditionalExpression':
      next(node.test as Node)
      next(node.consequent as Node)
      next(node.alternate as Node)
      return
    case 'ArrayExpression':
      for (const e of node.elements as Node[]) next(e)
      return
    default:
      throw new ExprError(`forbidden node "${node.type}"`)
  }
}

function walk(node: Node, scope: Scope, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new ExprError('maximum depth exceeded')
  switch (node.type) {
    case 'Literal':
      return node.value
    case 'Identifier': {
      const name = node.name as string
      // `hasOwn` (NOT `in`): `in` walks the prototype → `constructor`/`toString` would be "known".
      if (!Object.hasOwn(scope, name)) throw new ExprError(`unknown identifier "${name}"`)
      return scope[name]
    }
    case 'MemberExpression':
      return member(node, scope, depth)
    case 'CallExpression':
      return call(node, scope, depth)
    case 'UnaryExpression':
      return unary(node, scope, depth)
    case 'BinaryExpression':
    case 'LogicalExpression':
      return binary(node, scope, depth)
    case 'ConditionalExpression':
      return walk(node.test as Node, scope, depth + 1)
        ? walk(node.consequent as Node, scope, depth + 1)
        : walk(node.alternate as Node, scope, depth + 1)
    case 'ArrayExpression':
      return (node.elements as Node[]).map((e) => walk(e, scope, depth + 1))
    default:
      throw new ExprError(`forbidden node "${node.type}"`)
  }
}

function memberKey(node: Node, scope: Scope, depth: number): string {
  const key = node.computed
    ? String(walk(node.property as Node, scope, depth + 1))
    : ((node.property as Node).name as string)
  if (FORBIDDEN_KEYS.has(key)) throw new ExprError(`forbidden key "${key}"`)
  return key
}

function member(node: Node, scope: Scope, depth: number): unknown {
  const obj = walk(node.object as Node, scope, depth + 1)
  const key = memberKey(node, scope, depth)
  if (obj == null) return undefined // safe navigation: $pregnancy.lmp without pregnancy → undefined
  if (typeof obj === 'function') throw new ExprError('member access forbidden on a function')
  return (obj as Record<string, unknown>)[key]
}

function call(node: Node, scope: Scope, depth: number): unknown {
  const callee = node.callee as Node
  const obj = callee.object as Node | undefined
  if (callee.type !== 'MemberExpression' || obj?.type !== 'Identifier' || obj.name !== '$fn') {
    throw new ExprError('only "$fn.<name>()" calls are allowed')
  }
  const fnName = memberKey(callee, scope, depth)
  const registry = scope.$fn as Record<string, unknown> | undefined
  // `hasOwn`: prevents calling an inherited prototype method ($fn.toString, $fn.hasOwnProperty…).
  const fn = registry != null && Object.hasOwn(registry, fnName) ? registry[fnName] : undefined
  if (typeof fn !== 'function') throw new ExprError(`unknown function "${fnName}"`)
  const args = (node.arguments as Node[]).map((a) => walk(a, scope, depth + 1))
  return (fn as (...a: unknown[]) => unknown)(...args)
}

function unary(node: Node, scope: Scope, depth: number): unknown {
  const v = walk(node.argument as Node, scope, depth + 1)
  switch (node.operator) {
    case '!':
      return !v
    case '-':
      return -(v as number)
    case '+':
      return +(v as number)
    default:
      throw new ExprError(`forbidden unary operator "${node.operator}"`)
  }
}

function binary(node: Node, scope: Scope, depth: number): unknown {
  const op = node.operator as string
  if (op === '&&') {
    const l = walk(node.left as Node, scope, depth + 1)
    return l ? walk(node.right as Node, scope, depth + 1) : l
  }
  if (op === '||') {
    const l = walk(node.left as Node, scope, depth + 1)
    // Truthiness `||`, not nullish `??`: a falsy left must still evaluate the right.
    return l ? l : walk(node.right as Node, scope, depth + 1)
  }
  const l = walk(node.left as Node, scope, depth + 1)
  const r = walk(node.right as Node, scope, depth + 1)
  switch (op) {
    case '+':
      return binaryPlus(l, r)
    case '-':
      return binaryNumber(l, r, (a, b) => a - b)
    case '*':
      return binaryNumber(l, r, (a, b) => a * b)
    case '/':
      return binaryNumber(l, r, (a, b) => a / b)
    case '%':
      return binaryNumber(l, r, (a, b) => a % b)
    // Strict only — `==`/`===` identical (bans `'0' == 0`).
    case '==':
    case '===':
      return l === r
    case '!=':
    case '!==':
      return l !== r
    case '<':
      return binaryCompare(l, r, (a, b) => a < b)
    case '<=':
      return binaryCompare(l, r, (a, b) => a <= b)
    case '>':
      return binaryCompare(l, r, (a, b) => a > b)
    case '>=':
      return binaryCompare(l, r, (a, b) => a >= b)
    default:
      throw new ExprError(`forbidden binary operator "${op}"`)
  }
}

/** `+` keeps JS string-concat vs numeric-add rules without an `any` cast. */
function binaryPlus(l: unknown, r: unknown): string | number {
  if (typeof l === 'string' || typeof r === 'string') return String(l) + String(r)
  return Number(l) + Number(r)
}

function binaryNumber(l: unknown, r: unknown, op: (a: number, b: number) => number): number {
  return op(Number(l), Number(r))
}

function binaryCompare(
  l: unknown,
  r: unknown,
  op: (a: number | string, b: number | string) => boolean,
): boolean {
  if (typeof l === 'string' && typeof r === 'string') return op(l, r)
  return op(Number(l), Number(r))
}

/**
 * Curated `$fn` registry — pure, deterministic, side-effect free; nothing else is callable.
 */
export const FN_REGISTRY: Record<string, (...args: never[]) => unknown> = {
  gestationalAgeWeeks: (lmp: string, at: string) => gestationalAge(lmp, at)?.weeks ?? null,
  gestationalAgeDays: (lmp: string, at: string) => gestationalAge(lmp, at)?.days ?? null,
  gestationalAgeTotalDays: (lmp: string, at: string) => gestationalAge(lmp, at)?.totalDays ?? null,
  dpa: (lmp: string, days?: number) => estimatedDueDate(lmp, days ?? undefined),
  imc: (w: number, h: number) => bmi(w, h),
  daysBetween: (a: string, b: string) => daysBetween(a, b),
  addDays: (iso: string, n: number) => addDays(iso, n),
  round: (x: number, n = 0) => {
    const f = 10 ** n
    return Math.round(x * f) / f
  },
  floor: (x: number) => Math.floor(x),
  ceil: (x: number) => Math.ceil(x),
  abs: (x: number) => Math.abs(x),
  min: (...xs: number[]) => Math.min(...xs),
  max: (...xs: number[]) => Math.max(...xs),
  includes: (arr: unknown, v: unknown) => Array.isArray(arr) && arr.includes(v),
  isBlank: (v: unknown) => v == null || v === '' || (Array.isArray(v) && v.length === 0),
  coalesce: (...xs: unknown[]) => xs.find((x) => x != null && x !== ''),
}
