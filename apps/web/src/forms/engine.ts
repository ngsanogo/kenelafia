import type { FormAnswers, FormDefinition, FormFieldScope, FormItem } from '@kenelafia/domain/forms'
import type { ObservationValue } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { evalExpr, FN_REGISTRY, parseExpr, type Scope } from './expr'

/**
 * Pure form engine: visibility (`enableWhen`), derived values, validation. Fixed-point over active
 * fields (hidden excluded from context) with an anti-cycle cap. No React.
 */

export interface FormContext {
  patient?: Record<string, unknown>
  pregnancy?: Record<string, unknown>
  encounter?: Record<string, unknown>
  today: string
}

export interface FormState {
  /** linkId → visible/active. */
  enabled: Record<string, boolean>
  /** linkId → effective value (entered input merged with derived values). */
  values: Record<string, unknown>
  /** linkId → blocking error message (missing required field, etc.). */
  errors: Record<string, string>
}

/** Flattens the definition into an ordered field list (leaves with a concept or calculation). */
export function flattenFields(def: FormDefinition): FormItem[] {
  const out: FormItem[] = []
  const walk = (items: FormItem[]) => {
    for (const it of items) {
      if (it.type === 'group') walk(it.items ?? [])
      else out.push(it)
    }
  }
  walk(def.items)
  return out
}

function buildScope(values: Record<string, unknown>, ctx: FormContext): Scope {
  return {
    $reponse: values,
    $patient: ctx.patient ?? {},
    $pregnancy: ctx.pregnancy ?? {},
    $encounter: ctx.encounter ?? {},
    $today: ctx.today,
    $fn: FN_REGISTRY,
  }
}

const MAX_ITERATIONS = 50

/**
 * Resolve visibility + derived + errors. Caps iterations on a cycle; `validateFormDefinition` rejects cycles upstream.
 */
export function evaluateForm(
  def: FormDefinition,
  rawAnswers: Record<string, unknown>,
  ctx: FormContext,
): FormState {
  const fields = flattenFields(def)
  let enabled: Record<string, boolean> = {}
  let values: Record<string, unknown> = {}

  for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
    const nextEnabled: Record<string, boolean> = {}
    const nextValues: Record<string, unknown> = {}
    const scope = buildScope(values, ctx)

    for (const f of fields) {
      const on = f.enableWhen ? Boolean(safeEval(f.enableWhen, scope)) : true
      nextEnabled[f.linkId] = on
      if (!on) continue
      if (f.calculatedExpression) {
        nextValues[f.linkId] = derivedValue(safeEval(f.calculatedExpression, scope))
      } else if (f.linkId in rawAnswers) {
        nextValues[f.linkId] = rawAnswers[f.linkId]
      }
    }

    const stable = sameKeys(enabled, nextEnabled) && shallowEqual(values, nextValues)
    enabled = nextEnabled
    values = nextValues
    if (stable) break
  }

  const errors = validateAnswers(fields, enabled, values)
  return { enabled, values, errors }
}

/** Non-finite numbers are no value (avoids "NaN kg/m²" on screen, in alerts, or in storage). */
function derivedValue(v: unknown): unknown {
  return typeof v === 'number' && !Number.isFinite(v) ? undefined : v
}

/** Evaluates an expression while swallowing runtime errors (missing data must not break the screen). */
function safeEval(expr: string, scope: Scope): unknown {
  try {
    return evalExpr(expr, scope)
  } catch {
    return undefined
  }
}

function validateAnswers(
  fields: FormItem[],
  enabled: Record<string, boolean>,
  values: Record<string, unknown>,
): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const f of fields) {
    if (!enabled[f.linkId] || f.readOnly || f.calculatedExpression) continue
    if (f.required && isBlank(values[f.linkId])) {
      errors[f.linkId] = S.encounter.fieldRequired
    }
  }
  return errors
}

function isBlank(v: unknown): boolean {
  return v == null || v === '' || (Array.isArray(v) && v.length === 0)
}

export interface AnsweredConcept {
  /** Field that asked — stamp `Observation.sourceForm` at write time (no later guess from a renamed def). */
  linkId: string
  conceptCode: string
  value: unknown
  /** Whose fact this is — see `FormFieldScope`. Decides whether an unchanged value is rewritten. */
  scope: FormFieldScope
  derived: boolean
  /** Derivation identity for provenance (`calculatedExpression`); absent for hand-entered answers. */
  rule?: string
}

/** Enterable (non-derived) active concepts with values → persist as Observations. */
export function answeredConcepts(def: FormDefinition, state: FormState): AnsweredConcept[] {
  const out: AnsweredConcept[] = []
  for (const f of flattenFields(def)) {
    if (!f.conceptCode || !state.enabled[f.linkId]) continue
    const value = state.values[f.linkId]
    if (isBlank(value)) continue
    out.push({
      linkId: f.linkId,
      conceptCode: f.conceptCode,
      value,
      scope: f.scope ?? 'response',
      derived: Boolean(f.calculatedExpression),
      rule: f.calculatedExpression,
    })
  }
  return out
}

/**
 * Concepts to read back into a fresh form: `prefillFromPrevious` (convenience) and
 * `scope: 'patient'` (record value — blank would invite a duplicate write). Listed here so both stay in step.
 */
export function prefillConceptCodes(def: FormDefinition): string[] {
  return flattenFields(def)
    .filter((f) => f.conceptCode != null && (f.prefillFromPrevious === true || f.scope === 'patient'))
    .map((f) => f.conceptCode!)
}

/**
 * Human-entered answers keyed by `linkId` (`FormResponse` payload). Unlike `answeredConcepts`,
 * keyed by question not concept, and excludes derived values (already stamped on Observations).
 */
export function enteredAnswers(def: FormDefinition, state: FormState): FormAnswers {
  const out: Record<string, ObservationValue> = {}
  for (const f of flattenFields(def)) {
    if (f.calculatedExpression || !state.enabled[f.linkId]) continue
    const value = state.values[f.linkId]
    if (isBlank(value)) continue
    out[f.linkId] = value as ObservationValue
  }
  return out
}

/** Compiles all expressions in a definition (early syntax error detection). */
export function compileExpressions(def: FormDefinition): string[] {
  const problems: string[] = []
  for (const f of flattenFields(def)) {
    for (const [kind, expr] of [
      ['enableWhen', f.enableWhen],
      ['calculatedExpression', f.calculatedExpression],
    ] as const) {
      if (!expr) continue
      try {
        parseExpr(expr)
      } catch (e) {
        problems.push(`${f.linkId}.${kind}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }
  return problems
}

function sameKeys(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => a[k] === b[k])
}
function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => Object.is(a[k], b[k]))
}
