import type { AnswerDef, AnswerGroupDef } from '@/clinical/types'
import { S } from '@/i18n'
import { conceptLabel, conceptSearchTerms } from '@/clinical/conceptNames'

/**
 * Pure filter for a large searchable coded set (e.g. the primary-care diagnoses): accent-folded
 * token-AND over label + code + keywords. Kept out of the widget for unit testing.
 */

/** Lowercase + strip diacritics (é→e) + trim — so accented FR catalog labels and unaccented queries match. */
export function foldText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
}

/** Accent-folded text with spaces/hyphens removed — e.g. "Pré-éclampsie" → "preeclampsie". */
export function foldCompact(s: string): string {
  return foldText(s).replace(/[\s-–—]+/g, '')
}

/**
 * Folded searchable text of an answer: local code + label + keywords, joined — plus the ICD-10 code
 * when the operator's coding pack supplies one, so a coder can type it.
 */
function answerHaystack(a: AnswerDef): string {
  return foldText([a.code, a.icd10 ?? '', ...conceptSearchTerms(a)].join(' '))
}

/** True if EVERY token of the query is found in the answer's haystack (empty query matches all). */
export function answerMatchesQuery(a: AnswerDef, query: string): boolean {
  const tokens = foldText(query).split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  const hay = answerHaystack(a)
  const hayCompact = foldCompact(hay)
  return tokens.every((t) => hay.includes(t) || hayCompact.includes(foldCompact(t)))
}

/** Filter by query, capped at `limit` (preserve catalog order). */
export function filterAnswers(answers: AnswerDef[], query: string, limit = 50): AnswerDef[] {
  const tokens = foldText(query).split(/\s+/).filter(Boolean)
  const out: AnswerDef[] = []
  for (const a of answers) {
    if (tokens.length === 0 || answerMatchesQuery(a, query)) out.push(a)
    if (out.length >= limit) break
  }
  return out
}

/** Display text of a coded answer in the combobox / selected input: "Label", or "Label · ICD-10". */
export function answerOptionText(a: AnswerDef): string {
  const label = conceptLabel(a)
  return a.icd10 ? `${label} · ${a.icd10}` : label
}

/** A run of answers sharing one catalogue group, for a sectioned picker. */
export interface AnswerSection {
  /** Group code, or `AUTRES_SECTION_ID` for answers filed under no group. */
  id: string
  label: string
  items: AnswerDef[]
}

/** Section holding answers filed under no group. */
export const AUTRES_SECTION_ID = 'AUTRES'

/**
 * Sections in the value set's own group order, "Autres" last — stable across query changes. An
 * answer under no group, or under a group the list does not declare, lands in "Autres": never
 * dropped, since missing from the picker would read as missing from the catalogue.
 */
export function groupAnswers(
  answers: readonly AnswerDef[],
  groups: readonly AnswerGroupDef[] = [],
): AnswerSection[] {
  const declared = new Set(groups.map((g) => g.code))
  const sections = new Map<string, AnswerDef[]>()
  for (const a of answers) {
    const id = a.group !== undefined && declared.has(a.group) ? a.group : AUTRES_SECTION_ID
    sections.set(id, [...(sections.get(id) ?? []), a])
  }
  const ordered: AnswerSection[] = []
  for (const g of groups) {
    const items = sections.get(g.code)
    if (items) ordered.push({ id: g.code, label: conceptLabel(g), items })
  }
  const others = sections.get(AUTRES_SECTION_ID)
  return others
    ? [...ordered, { id: AUTRES_SECTION_ID, label: S.common.otherSection, items: others }]
    : ordered
}
