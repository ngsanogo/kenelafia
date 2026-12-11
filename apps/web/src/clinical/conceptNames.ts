import { getActiveLocale } from '@/i18n'
import type { AnswerDef, ConceptDef, ConceptName, LabelRole } from './types'

/**
 * THE label side of a concept — the only place that turns an identity into something a human reads.
 *
 * A concept's `code` is a key persisted in every Observation and every `enableWhen` expression.
 * Several codes read like French words (`hauteur-uterine`), which can make a rename look cheap. It
 * is not: renaming a code is a data migration, and translating one is impossible. So the code
 * carries identity and NOTHING else, and every displayable string comes from `names`.
 *
 * The French shorthand (`frLabel` / `frLabelShort` / `keywords`) is folded in here, so a caller
 * never has to know whether a label was authored compactly or as an explicit `ConceptName`.
 */

/** The clinical source language: the locale the shorthand fields are written in. */
export const SOURCE_LOCALE = 'fr'

type Named = Pick<ConceptDef, 'frLabel' | 'frLabelShort' | 'names'>

/** Is this a concept (which has a short form) rather than an answer? */
function isConcept(def: Named | AnswerDef): def is ConceptDef {
  return typeof (def as ConceptDef).frLabelShort === 'string'
}

/**
 * Every name of a concept or answer, shorthand folded in, in a stable order: the French shorthand
 * first (so it wins ties by declaration order), then whatever `names` adds.
 *
 * Duplicates are NOT removed. An author who repeats the French label as an explicit entry has
 * written something contradictory or redundant, and `conceptNameProblems` is where that is
 * reported — silently collapsing it here would hide the mistake from the only check that looks.
 */
export function conceptNames(def: ConceptDef | AnswerDef): ConceptName[] {
  const out: ConceptName[] = [
    { locale: SOURCE_LOCALE, label: def.frLabel, role: 'full', preferred: true },
  ]
  if (isConcept(def) && def.frLabelShort) {
    out.push({ locale: SOURCE_LOCALE, label: def.frLabelShort, role: 'short', preferred: true })
  }
  for (const keyword of (def as AnswerDef).keywords ?? []) {
    out.push({ locale: SOURCE_LOCALE, label: keyword, role: 'search' })
  }
  out.push(...(def.names ?? []))
  return out
}

export interface LabelOptions {
  /** BCP 47 subtag. Defaults to the active UI locale. */
  locale?: string
  /** Defaults to `full`. */
  role?: LabelRole
}

/**
 * The label to show, resolved by locale then by role.
 *
 * Fallback order: the requested (locale, role) marked preferred → any (locale, role) → the
 * requested locale's full label → the SOURCE locale's. It **never** falls back to the
 * `code`: a database key on a clinician's screen is worse than a label in the wrong language,
 * because the wrong language is visibly wrong and a slug is not. Since `frLabel` is mandatory,
 * the last fallback always exists.
 */
export function conceptLabel(def: ConceptDef | AnswerDef, options: LabelOptions = {}): string {
  const names = conceptNames(def)
  const locale = options.locale ?? getActiveLocale()
  const role = options.role ?? 'full'
  const pick = (l: string, r: LabelRole) => {
    const matching = names.filter((n) => n.locale === l && (n.role ?? undefined) === r)
    return (matching.find((n) => n.preferred) ?? matching[0])?.label
  }
  return (
    pick(locale, role) ??
    pick(locale, 'full') ??
    pick(SOURCE_LOCALE, role) ??
    pick(SOURCE_LOCALE, 'full') ??
    def.frLabel
  )
}

/**
 * Short label for dense views (flowsheet headers), falling back to the full one — a truncated
 * header is a display choice, an empty one is a bug.
 */
export function conceptShortLabel(def: ConceptDef | AnswerDef, options: LabelOptions = {}): string {
  return conceptLabel(def, { ...options, role: 'short' })
}

/**
 * Everything a search may match on: every label in every locale, including `search` handles
 * that are never displayed — ONE source of synonyms across every locale.
 */
export function conceptSearchTerms(def: ConceptDef | AnswerDef): string[] {
  return conceptNames(def).map((n) => n.label)
}

/**
 * Structural problems in a name set, for the fail-closed pack validation. Takes the names as an
 * argument, so a test can hand it a broken set and require red.
 *
 * What it refuses is what would make a label resolve to the wrong thing SILENTLY: two
 * `full` labels competing for one locale, two `preferred` flags competing for one
 * (locale, role), and empty strings, which resolve to a blank on screen rather than to an error.
 */
export function conceptNameProblems(label: string, names: ConceptName[]): string[] {
  const problems: string[] = []
  const preferredBy = new Map<string, number>()
  const fullBy = new Map<string, number>()
  for (const name of names) {
    if (!name.locale.trim()) problems.push(`${label}: name has no locale`)
    if (!name.label.trim()) problems.push(`${label}: empty name (locale ${name.locale})`)
    const key = `${name.locale}/${name.role ?? 'synonym'}`
    if (name.preferred) preferredBy.set(key, (preferredBy.get(key) ?? 0) + 1)
    if (name.role === 'full') {
      fullBy.set(name.locale, (fullBy.get(name.locale) ?? 0) + 1)
    }
  }
  for (const [key, count] of preferredBy) {
    if (count > 1) problems.push(`${label}: ${count} names marked preferred for ${key}`)
  }
  for (const [locale, count] of fullBy) {
    if (count > 1) {
      problems.push(`${label}: ${count} full labels in ${locale} — only one is allowed`)
    }
  }
  return problems
}
