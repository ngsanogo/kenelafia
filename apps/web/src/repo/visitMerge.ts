/**
 * A form holds what its record was when it opened. Saving it as it stands would treat what a
 * colleague has recorded since as blanked by the person, and their older values as a new choice.
 * Keys are questions (`linkId`) for a response's answers, concepts for a visit's observations.
 */
export type Values = Readonly<Record<string, unknown>>

/** What the record held, and what the form showed, when it opened. */
export interface Opened {
  readonly record: Values
  readonly shown: Values
}

/** Nothing recorded, nothing shown: the form opened on an empty visit. */
export const NOTHING: Values = {}

/** Key order is ignored: the seal sorts the keys of what it stores. */
export function sameValue(a: unknown, b: unknown): boolean {
  return canonicalBytes(a ?? null) === canonicalBytes(b ?? null)
}

/**
 * Canonical bytes of a value: object keys sorted, array order kept (it can carry meaning, like the
 * order in which a form asks its questions).
 */
export function canonicalBytes(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalBytes).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalBytes(v)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/**
 * The keys where the record must stay as it is: someone changed them since the form opened, and the
 * person did not. A blank never erases what the person has not seen, so it leaves them too.
 */
export function keptFromRecord(opened: Opened, record: Values, form: Values): Set<string> {
  const keys = new Set([opened.record, record, form].flatMap((values) => Object.keys(values)))
  return new Set(
    [...keys].filter((key) => {
      if (sameValue(record[key], opened.record[key])) return false
      return form[key] === undefined || sameValue(form[key], opened.shown[key])
    }),
  )
}

/** What to store: the form's values, and the record's where it must stay as it is. */
export function mergeWithRecord(opened: Opened, record: Values, form: Values): Values {
  const kept = keptFromRecord(opened, record, form)
  const merged: Record<string, unknown> = {}
  for (const key of new Set([...Object.keys(form), ...kept])) {
    const value = kept.has(key) ? record[key] : form[key]
    if (value !== undefined) merged[key] = value
  }
  return merged
}

/** The form now shows these values in place of its own: it is open on them, and on their record. */
export function afterShowing(opened: Opened, record: Values, shown: Values): Opened {
  const seen = Object.fromEntries(Object.keys(shown).map((key) => [key, record[key]]))
  return { record: { ...opened.record, ...seen }, shown: { ...opened.shown, ...shown } }
}

/**
 * After a write, the form has been opened on what it wrote. Where the record kept something else,
 * nothing moves: the form still shows its old value, which the next write must not take as new.
 */
export function afterWrite(opened: Opened, stored: Values, form: Values): Opened {
  const record: Record<string, unknown> = { ...opened.record }
  const shown: Record<string, unknown> = { ...opened.shown }
  for (const key of new Set([...Object.keys(stored), ...Object.keys(form), ...Object.keys(record)])) {
    if (!sameValue(stored[key], form[key])) continue
    record[key] = stored[key]
    shown[key] = form[key]
  }
  return { record, shown }
}
