/**
 * Structured patient identifiers — closed vocabulary, input validation, set algebra. Pure and
 * stateless, like the rest of this package.
 *
 * WHY A STRUCTURED LIST. A reception desk holds a NINA, an insurance number and a programme number.
 * A single free-text box for the three receives them as prose ("NINA 1234, mut. 78"), unsearchable
 * and unprojectable. Identity is the foundation the rest leans on: deduplication, record merge, FHIR
 * export and any future cross-site index all read the identifier, and none of them can read prose.
 *
 * STORAGE FORM vs COMPARISON FORM — the distinction this module exists to make. `normalizeValue`
 * keeps what the operator typed, minus noise (surrounding blanks, internal runs of whitespace):
 * separators inside an insurance number can be meaningful, so we do not decide they are not.
 * `identifierKey` is the tolerant form used to COMPARE — alphanumerics only, upper-cased — so that
 * "1234-5678" and "1234 5678" are one identifier for deduplication and for exact search, without
 * either spelling being erased from the record.
 *
 * VALIDATION IS AN INPUT GATE, NOT A READ FILTER. `validateIdentifier` guards what the form saves;
 * read paths show, search and export whatever is stored, because hiding a stored identifier would
 * hide part of the patient's identity.
 */

/**
 * Identifier systems the product knows about. Closed on purpose: an identifier whose issuing
 * authority nobody can name is not an identifier, it is a note.
 *
 * The values are internal CODES, not URIs. The FHIR `system` URI is a projection concern and lives
 * with the rest of the namespace (`domain/fhir/namespace.ts`) — this package has no business
 * knowing our canonical domain.
 */
export const IDENTIFIER_SYSTEM = {
  /** Numéro d'Identification NAtionale (NINA) — national identity number in the default catalog. */
  nina: 'nina',
  /**
   * The national number of another country, under the name its facility gives it
   * (`PatientIdentifier.name`). Its shape is not ours to know.
   */
  national: 'national',
  /** Carte Nationale d'Identité. */
  cni: 'cni',
  /** Health-coverage membership number (mutuelle, AMO, private insurer). */
  insurance: 'insurance',
  /** Enrolment number inside a vertical programme (nutrition, TB, PMTCT…). */
  program: 'program',
  /** Record number issued by ANOTHER facility — kept to reconcile a transfer. */
  record: 'record',
} as const

export type IdentifierSystem = keyof typeof IDENTIFIER_SYSTEM

export interface PatientIdentifier {
  system: IdentifierSystem
  /** Storage form — see `normalizeValue`. Never blank on a validated identifier. */
  value: string
  /**
   * What the facility calls a `national` number ("NNI"). Written with the number, so that whoever
   * reads the record elsewhere, or after the setting changed, still knows which one it is.
   */
  name?: string
}

/**
 * Membership test for the closed vocabulary.
 *
 * `Object.hasOwn`, never `raw in IDENTIFIER_SYSTEM`: `in` walks the prototype chain, so
 * `'constructor'`, `'toString'`, `'valueOf'` and `'hasOwnProperty'` would each pass as a legitimate
 * system — on a value that reaches the FHIR projection and decides which authority an identifier is
 * attributed to.
 */
export function isIdentifierSystem(raw: unknown): raw is IdentifierSystem {
  return typeof raw === 'string' && Object.hasOwn(IDENTIFIER_SYSTEM, raw)
}

/** Upper bound on a stored identifier — generous for any real issuer, closed against a pasted page. */
export const IDENTIFIER_MAX_LENGTH = 64

/**
 * Shape of a NINA, separators ignored: this many decimal digits followed by ONE check letter —
 * fifteen characters in all, e.g. `1 23 45 6 78 901 234 N`. Not an official specification, and the
 * trailing character is treated as opaque: the check-letter algorithm is unknown to us, and a
 * fabricated checksum would reject real people holding a valid card — the same reason the clinical
 * catalogues carry no guessed code of an outside terminology.
 */
export const NINA_DIGITS = 14
export const NINA_LENGTH = 15

export type IdentifierProblem =
  'unknown-system' | 'blank' | 'too-long' | 'illegal-character' | 'nina-shape'

export type IdentifierValidation =
  { ok: true; identifier: PatientIdentifier } | { ok: false; problem: IdentifierProblem }

/**
 * Storage form: outer blanks removed, internal runs of whitespace collapsed to one space, NFKC so a
 * full-width or otherwise exotic digit is stored as the ASCII one it displays as.
 *
 * Case is PRESERVED. Some issuers use meaningful letter casing, and the comparison form
 * (`identifierKey`) already removes case from every decision that depends on it.
 */
export function normalizeValue(raw: string): string {
  return raw.normalize('NFKC').replace(/\s+/g, ' ').trim()
}

/**
 * Comparison form — alphanumerics only, upper-cased. Two identifiers are THE SAME identifier when
 * their system and this key agree, whatever separators or case each spelling used.
 *
 * Diacritics are folded away first: an identifier is a machine token, and "É" typed for "E" must not
 * split one patient's identity into two.
 */
export function identifierKey(id: PatientIdentifier): string {
  return `${id.system}:${valueKey(id.value)}`
}

/** Comparison form of a bare value — the system-agnostic half of `identifierKey`. */
export function valueKey(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
}

/** Built from the two constants, so correcting the shape stays a one-line change. */
const NINA_SHAPE = new RegExp(`^[0-9]{${NINA_DIGITS}}[A-Z]{${NINA_LENGTH - NINA_DIGITS}}$`)

/**
 * Validates ONE identifier typed by a human, and returns it in storage form. `name` is the caller's
 * to add: it comes from the facility, not from the person typing.
 *
 * Reports a stable `problem` code rather than a message: the wording belongs to the locale files,
 * and a validation reason travels into logs, where an identifier value must never appear (§5).
 */
export function validateIdentifier(system: unknown, rawValue: string): IdentifierValidation {
  if (!isIdentifierSystem(system)) return { ok: false, problem: 'unknown-system' }

  const value = normalizeValue(rawValue)
  if (value.length > IDENTIFIER_MAX_LENGTH) return { ok: false, problem: 'too-long' }
  // Control characters would survive into a printed card and into the FHIR bundle.
  if (/[\p{Cc}\p{Cf}]/u.test(value)) return { ok: false, problem: 'illegal-character' }
  // Covers the empty string AND a value made only of punctuation ("--", "/"): both have an EMPTY
  // comparison form, so they would collapse together under `dedupeIdentifiers` and answer to a
  // punctuation-only search. One check, because `value === ''` is strictly subsumed by this one.
  if (valueKey(value) === '') return { ok: false, problem: 'blank' }

  // NINA shape: 14 digits then one check letter, whatever separators the card or the operator used.
  // Checked on the COMPARISON form so that "1 23 45 6 78 901 234 N" and "12345678901234N" are judged
  // the same — the value itself is stored exactly as typed.
  if (system === 'nina' && !NINA_SHAPE.test(valueKey(value))) {
    return { ok: false, problem: 'nina-shape' }
  }

  return { ok: true, identifier: { system, value } }
}

/**
 * Collapses identifiers that are the same one spelled differently, FIRST spelling wins.
 *
 * Order is preserved, and the surviving entry keeps the spelling already on the record: a save that
 * re-sends "1234 5678" for a stored "1234-5678" must not silently rewrite the record's own form.
 */
export function dedupeIdentifiers(list: readonly PatientIdentifier[]): PatientIdentifier[] {
  const seen = new Set<string>()
  const out: PatientIdentifier[] = []
  for (const id of list) {
    const key = identifierKey(id)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(id)
  }
  return out
}

/**
 * True when the list carries an identifier whose value matches `query`, under the comparison form —
 * ANY system.
 *
 * Exact match, never prefix. An identifier is a key: a partial one hitting a different patient is
 * how the wrong record gets opened, and a reception desk that typed eight of fifteen digits is
 * better told "not found" than shown a stranger's file.
 *
 * The empty-query guard is not redundant with the input gate. `validateIdentifier` refuses a value
 * whose comparison form is empty, but STORED values never went through it — a record migrated from
 * the old free-text field can hold anything. Without the guard, a search for "--" would return every
 * patient whose legacy identifier was punctuation.
 */
export function matchesIdentifier(list: readonly PatientIdentifier[], query: string): boolean {
  const wanted = valueKey(query)
  if (wanted === '') return false
  return list.some((id) => valueKey(id.value) === wanted)
}
