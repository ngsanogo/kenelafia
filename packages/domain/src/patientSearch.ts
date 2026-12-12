import { jaroWinkler, nationalPhone, normalizeName, stripDiacritics } from '@kenelafia/core/phonetics'
import { matchesIdentifier, valueKey, type PatientIdentifier } from '@kenelafia/core/identifier'

/**
 * What a patient search reads in the words typed, and whether a record answers them. PURE: the caller
 * owns the records, the order and the limit.
 *
 * A record answers when EVERY word finds its place in it. With "any word", the given name and the
 * surname of one person brought back everybody who shares either, and where one surname in seven is
 * the same that person was past the end of the list: the desk then registered them a second time.
 */

/** The part of a record a search reads. */
export interface SearchableRecord {
  readableId: string
  identifiers?: readonly PatientIdentifier[]
  phoneDigits?: string
  birthDate?: string
  birthDatePrecision?: string
  birthYear?: number
  family: string
  given: readonly string[]
  familyNormalized: string
  givenNormalized: string
}

type SearchWord =
  | { kind: 'name'; text: string }
  | { kind: 'year'; year: number }
  | { kind: 'date'; date: string }
  | { kind: 'phone'; digits: string }
  /** Holds a digit: the beginning of a record number, or a name such as "Inconnu2" or "Jumeau 2". */
  | { kind: 'number'; prefix: string }

export interface PatientQuery {
  words: readonly SearchWord[]
  /** The whole input as a record number or an issued identifier, which may be typed with spaces. */
  recordNumber: string | null
  identifier: string
}

/** Digits that can be a phone number, or the end of one; below, a number says too little. */
const PHONE_MIN_DIGITS = 5

/** Two spellings of one name ("Koulibaly", "Coulibaly"). Only used when no record has every word. */
const CLOSE_SPELLING = 0.88
const CLOSE_SPELLING_MIN_LETTERS = 3

function readDate(word: string): string | null {
  const dayFirst = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(word)
  if (dayFirst) return `${dayFirst[3]}-${dayFirst[2].padStart(2, '0')}-${dayFirst[1].padStart(2, '0')}`
  return /^\d{4}-\d{2}-\d{2}$/.test(word) ? word : null
}

/** Digits alone, with what people write between the groups of a phone number. */
const DIGITS_ONLY = /^[\d()+./-]+$/

const foldCase = (text: string): string => stripDiacritics(text).toUpperCase()

function readNumber(run: string): SearchWord {
  if (/^\d{4}$/.test(run)) return { kind: 'year', year: Number(run) }
  const digits = run.replace(/\D+/g, '')
  return digits.length >= PHONE_MIN_DIGITS
    ? { kind: 'phone', digits: nationalPhone(run) }
    : { kind: 'number', prefix: foldCase(run) }
}

/** `null` when the input says nothing (spaces, punctuation). */
export function readPatientQuery(input: string): PatientQuery | null {
  const words: SearchWord[] = []
  // A phone number is typed in groups ("06 21 43 08"): neighbouring groups of digits are one number.
  let run = ''
  const closeRun = () => {
    if (/\d/.test(run)) words.push(readNumber(run))
    run = ''
  }
  for (const raw of input.trim().split(/\s+/)) {
    const date = readDate(raw)
    if (!date && DIGITS_ONLY.test(raw)) {
      run += raw
      continue
    }
    closeRun()
    if (date) words.push({ kind: 'date', date })
    else if (/\d/.test(raw)) words.push({ kind: 'number', prefix: foldCase(raw) })
    else {
      const text = normalizeName(raw).replace(/ /g, '')
      if (text !== '') words.push({ kind: 'name', text })
    }
  }
  closeRun()

  const compact = input.toUpperCase().replace(/\s+/g, '')
  const recordNumber = /[0-9-]/.test(compact) ? compact : null
  const identifier = valueKey(input)
  if (words.length === 0 && identifier === '') return null
  return { words, recordNumber, identifier }
}

/** `typed` is what `name` says from `start` on, spaces aside. */
function reads(name: string, start: number, typed: string): boolean {
  let matched = 0
  for (let i = start; i < name.length && matched < typed.length; i++) {
    if (name[i] === ' ') continue
    if (name[i] !== typed[matched]) return false
    matched += 1
  }
  return matched === typed.length
}

/**
 * The typed letters open one of the words of the name: the second surname or given name of a person
 * finds them as the first does. Spaces aside, because "Ndiaye" and "N'Diaye" are one name.
 */
function opensAWord(name: string, typed: string): boolean {
  let start = 0
  do {
    if (reads(name, start, typed)) return true
    start = name.indexOf(' ', start) + 1
  } while (start > 0)
  return false
}

function answersWord(record: SearchableRecord, word: SearchWord): boolean {
  switch (word.kind) {
    case 'name':
      return (
        opensAWord(record.familyNormalized, word.text) || opensAWord(record.givenNormalized, word.text)
      )
    case 'year':
      return record.birthYear === word.year
    case 'date':
      // A date known by its year is stored as a day nobody gave: it is not that person's birthday.
      return record.birthDatePrecision === 'day' && record.birthDate === word.date
    case 'phone':
      return record.phoneDigits?.includes(word.digits) ?? false
    case 'number':
      return (
        record.readableId.toUpperCase().startsWith(word.prefix) || hasNumberedName(record, word.prefix)
      )
  }
}

/**
 * The normalized names lose their digits, so a name that holds some is read as it was written. Reading
 * the letters alone would answer "BA-00012" with everybody whose name is Ba.
 */
function hasNumberedName(record: SearchableRecord, typed: string): boolean {
  return [record.family, ...record.given].some(
    (name) =>
      /\d/.test(name) &&
      foldCase(name)
        .split(/\s+/)
        .some((part) => part.startsWith(typed)),
  )
}

/** The record has every word typed, or is the one whose number was typed. */
export function answersQuery(record: SearchableRecord, query: PatientQuery): boolean {
  if (query.recordNumber !== null && record.readableId.toUpperCase().startsWith(query.recordNumber)) {
    return true
  }
  // Whole, never by its beginning: part of an identifier must not open somebody else's record.
  if (query.identifier !== '' && matchesIdentifier(record.identifiers ?? [], query.identifier)) {
    return true
  }
  return query.words.length > 0 && query.words.every((word) => answersWord(record, word))
}

/** How near a record comes to a query nobody answers whole. */
export interface Nearness {
  /** Words of the query found in the record, as typed or in a close spelling. */
  found: number
  /** Those found as typed. */
  asTyped: number
}

/**
 * Measures records against one query. Keep the returned function for the whole search: it remembers
 * each name it compared, and a register holds few different ones.
 */
export function nearnessTo(query: PatientQuery): (record: SearchableRecord) => Nearness {
  const compared = new Map<string, boolean>()
  const spelledLike = (typed: string, name: string): boolean => {
    const key = `${typed} ${name}`
    let close = compared.get(key)
    if (close === undefined) {
      close = jaroWinkler(typed, name) >= CLOSE_SPELLING
      compared.set(key, close)
    }
    return close
  }
  return (record) => {
    const nearness: Nearness = { found: 0, asTyped: 0 }
    let names: string[] | null = null
    for (const word of query.words) {
      if (answersWord(record, word)) {
        nearness.found += 1
        nearness.asTyped += 1
      } else if (word.kind === 'name' && word.text.length >= CLOSE_SPELLING_MIN_LETTERS) {
        names ??= `${record.familyNormalized} ${record.givenNormalized}`.split(' ')
        if (names.some((name) => spelledLike(word.text, name))) nearness.found += 1
      }
    }
    return nearness
  }
}
