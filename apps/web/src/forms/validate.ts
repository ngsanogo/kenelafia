import {
  FORM_FIELD_SCOPES,
  ITEM_TYPES,
  WIDGET_HINTS,
  type FormDefinition,
  type FormItem,
  type WidgetHint,
} from '@kenelafia/domain/forms'
import { parseExpr } from './expr'
import { flattenFields } from './engine'
import { getConcept } from '@/clinical/registry'
import type { ValueType } from '@/core/valueType'

/** Membership in a closed list, tolerant of non-string values from raw packs. */
function inList(list: readonly string[], v: unknown): boolean {
  return typeof v === 'string' && list.includes(v)
}

const FORM_KEYS = new Set(['code', 'version', 'title', 'items'])
const ITEM_KEYS = new Set([
  'linkId',
  'type',
  'text',
  'help',
  'conceptCode',
  'required',
  'readOnly',
  'enableWhen',
  'calculatedExpression',
  'widget',
  'items',
  'prefillFromPrevious',
  'graphable',
  'scope',
  'longitudinal',
])

/**
 * Structural validation (hand-written, CSP-safe — no Ajv). Rejects bad shape before the semantic
 * pass. A form pack is security data: malformed JSON must never reach the engine.
 */
function validateStructure(def: FormDefinition): string[] {
  const problems: string[] = []
  const isStr = (v: unknown) => typeof v === 'string'
  const isBool = (v: unknown) => typeof v === 'boolean'
  const nonEmpty = (v: unknown) => typeof v === 'string' && v.length > 0

  if (!def || typeof def !== 'object') return ['Invalid form definition (object expected).']
  if (!nonEmpty(def.code)) problems.push('FormDefinition.code missing or empty.')
  if (!nonEmpty(def.version)) problems.push('FormDefinition.version missing or empty.')
  if (!nonEmpty(def.title)) problems.push('FormDefinition.title missing or empty.')
  for (const k of Object.keys(def))
    if (!FORM_KEYS.has(k)) problems.push(`FormDefinition: unknown key "${k}".`)
  if (!Array.isArray(def.items)) {
    problems.push('FormDefinition.items must be an array.')
    return problems
  }

  const walk = (items: unknown, path: string) => {
    if (!Array.isArray(items)) {
      problems.push(`${path}: items must be an array.`)
      return
    }
    items.forEach((raw, i) => {
      const at = `${path}[${i}]`
      if (!raw || typeof raw !== 'object') {
        problems.push(`${at}: invalid item (object expected).`)
        return
      }
      const it = raw as Record<string, unknown>
      const id = nonEmpty(it.linkId) ? String(it.linkId) : at
      if (!nonEmpty(it.linkId)) problems.push(`${at}: linkId missing or empty.`)
      if (!inList(ITEM_TYPES, it.type))
        problems.push(`${id}: invalid type "${String(it.type)}" (expected group|field).`)
      for (const key of ['text', 'help', 'conceptCode', 'enableWhen', 'calculatedExpression'] as const) {
        if (it[key] !== undefined && !isStr(it[key])) problems.push(`${id}: "${key}" must be a string.`)
      }
      for (const key of [
        'required',
        'readOnly',
        'prefillFromPrevious',
        'graphable',
        'longitudinal',
      ] as const) {
        if (it[key] !== undefined && !isBool(it[key]))
          problems.push(`${id}: "${key}" must be a boolean.`)
      }
      if (it.widget !== undefined && !inList(WIDGET_HINTS, it.widget))
        problems.push(`${id}: invalid widget "${JSON.stringify(it.widget)}".`)
      if (it.scope !== undefined && !inList(FORM_FIELD_SCOPES, it.scope))
        problems.push(`${id}: invalid scope "${JSON.stringify(it.scope)}".`)
      if (it.items !== undefined && !Array.isArray(it.items))
        problems.push(`${id}: "items" must be an array.`)
      for (const k of Object.keys(it)) if (!ITEM_KEYS.has(k)) problems.push(`${id}: unknown key "${k}".`)

      if (it.type === 'group') {
        // Longitudinal = host flowsheet (no items OK); any other empty group is an authoring mistake.
        if (it.longitudinal !== true && (!Array.isArray(it.items) || it.items.length === 0))
          problems.push(`${id}: a group must contain items.`)
        // Engine evaluates leaves only — group-level expressions would be silently ignored.
        if (it.enableWhen !== undefined)
          problems.push(`${id}: a group cannot carry enableWhen (not supported).`)
        if (it.calculatedExpression !== undefined)
          problems.push(`${id}: a group cannot carry calculatedExpression (not supported).`)
        // Scope writes a captured value; a group captures nothing.
        if (it.scope !== undefined)
          problems.push(`${id}: a group cannot carry scope (fields carry it, not sections).`)
      } else if (it.type === 'field') {
        // `longitudinal` is section rendering only.
        if (it.longitudinal !== undefined) problems.push(`${id}: only a group can be longitudinal.`)
        if (!nonEmpty(it.conceptCode) && !nonEmpty(it.calculatedExpression)) {
          problems.push(`${id}: a field must have conceptCode or calculatedExpression.`)
        }
        if (Array.isArray(it.items) && it.items.length)
          problems.push(`${id}: a field cannot contain items.`)
        // Patient scope looks up by concept — without one it silently behaves as `response`.
        if (it.scope === 'patient' && !nonEmpty(it.conceptCode))
          problems.push(`${id}: scope "patient" requires a conceptCode.`)
      }
      if (Array.isArray(it.items)) walk(it.items, id)
    })
  }
  walk(def.items, 'items')
  return problems
}

/** Widget ↔ concept datatype compatibility (override allowed only when consistent). */
const WIDGET_VALUE_TYPES: Record<WidgetHint, ValueType[]> = {
  number: ['quantity', 'integer'],
  text: ['string'],
  textarea: ['string'],
  select: ['code'],
  search: ['code'],
  radio: ['code'],
  checkboxes: ['code'],
  switch: ['boolean'],
  date: ['dateTime'],
}

/**
 * Validate a `FormDefinition`: structure first, then semantics (concepts, cycles, refs).
 * Cycles are explicit errors. Run at authoring/build time — forms ship as code.
 */
export function validateFormDefinition(def: FormDefinition): string[] {
  // Semantic pass assumes well-formed shape.
  const structural = validateStructure(def)
  if (structural.length) return structural

  const problems: string[] = []
  const fields = flattenFields(def)
  const linkIds = new Set<string>()

  for (const f of collectAll(def.items)) {
    if (linkIds.has(f.linkId)) problems.push(`Duplicate linkId: ${f.linkId}`)
    linkIds.add(f.linkId)
  }

  for (const f of fields) {
    if (f.conceptCode && !getConcept(f.conceptCode)) {
      problems.push(`${f.linkId} → unknown concept: ${f.conceptCode}`)
    }
    if (f.calculatedExpression && !f.readOnly) {
      problems.push(`${f.linkId}: a calculated field must be readOnly`)
    }
    if (f.widget && f.conceptCode) {
      const concept = getConcept(f.conceptCode)
      if (concept && !WIDGET_VALUE_TYPES[f.widget].includes(concept.valueType)) {
        problems.push(`${f.linkId}: widget "${f.widget}" incompatible with type ${concept.valueType}`)
      }
    }
  }

  const deps = new Map<string, Set<string>>()
  for (const f of fields) {
    const referenced = new Set<string>()
    for (const expr of [f.enableWhen, f.calculatedExpression]) {
      if (!expr) continue
      let ast
      try {
        ast = parseExpr(expr)
      } catch (e) {
        problems.push(`${f.linkId}: ${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      for (const ref of responseRefs(ast)) referenced.add(ref)
    }
    for (const ref of referenced) {
      if (!linkIds.has(ref)) problems.push(`${f.linkId} references unknown linkId: ${ref}`)
    }
    deps.set(f.linkId, referenced)
  }

  const cycle = findCycle(deps)
  if (cycle) problems.push(`Dependency cycle: ${cycle.join(' → ')}`)

  return problems
}

/** linkIds referenced via `$reponse.<name>` or `$reponse["name"]` in an AST. */
function responseRefs(ast: unknown): string[] {
  const out: string[] = []
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    const node = n as Record<string, unknown>
    if (node.type === 'MemberExpression' && isIdentifier(node.object, '$reponse')) {
      const name = memberName(node)
      if (name) out.push(name)
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) v.forEach(visit)
      else if (v && typeof v === 'object') visit(v)
    }
  }
  visit(ast)
  return out
}

function isIdentifier(n: unknown, name: string): boolean {
  return (
    !!n &&
    typeof n === 'object' &&
    (n as Record<string, unknown>).type === 'Identifier' &&
    (n as Record<string, unknown>).name === name
  )
}
function memberName(node: Record<string, unknown>): string | undefined {
  const prop = node.property as Record<string, unknown> | undefined
  if (!node.computed && prop?.type === 'Identifier') return prop.name as string
  if (node.computed && prop?.type === 'Literal' && typeof prop.value === 'string') return prop.value
  return undefined
}

/** Detects a cycle in the dependency graph (tricolor DFS). Returns the path or null. */
function findCycle(deps: Map<string, Set<string>>): string[] | null {
  const WHITE = 0,
    GRAY = 1,
    BLACK = 2
  const color = new Map<string, number>()
  const stack: string[] = []

  const dfs = (node: string): string[] | null => {
    color.set(node, GRAY)
    stack.push(node)
    for (const next of deps.get(node) ?? []) {
      if (!deps.has(next)) continue
      const c = color.get(next) ?? WHITE
      if (c === GRAY) return [...stack.slice(stack.indexOf(next)), next]
      if (c === WHITE) {
        const found = dfs(next)
        if (found) return found
      }
    }
    stack.pop()
    color.set(node, BLACK)
    return null
  }

  for (const node of deps.keys()) {
    if ((color.get(node) ?? WHITE) === WHITE) {
      const found = dfs(node)
      if (found) return found
    }
  }
  return null
}

function collectAll(items: FormItem[]): FormItem[] {
  const out: FormItem[] = []
  const walk = (list: FormItem[]) => {
    for (const it of list) {
      out.push(it)
      if (it.items) walk(it.items)
    }
  }
  walk(items)
  return out
}
