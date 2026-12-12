import { canonicalizeBirthDate, isPlausibleYear, type CanonicalBirthDate } from './birthDate'
import type { AdministrativeGender } from './entities'

/**
 * Patient CSV import — pure parse/validate, identity fields only (no clinical guessing).
 * Storage writes go through `repos.patients.create` like hand registration.
 */

export interface PatientImportRow {
  /** 1-based line number in the file (line 1 is the header). */
  line: number
  family: string
  given: string[]
  gender: AdministrativeGender
  birth: CanonicalBirthDate
  phone?: string
  village?: string
  commune?: string
}

export type PatientImportRowErrorCode =
  'missing-family' | 'missing-given' | 'bad-gender' | 'bad-birth-date' | 'bad-phone' | 'field-too-long'

export interface PatientImportRowError {
  line: number
  code: PatientImportRowErrorCode
  /** The offending raw value, for the error list in the UI. */
  detail?: string
}

export type PatientImportFileErrorCode =
  | 'empty'
  | 'missing-columns'
  | 'too-many-rows'
  /** Dates written month first: read day first, half of them would be another day. */
  | 'month-first-dates'

type Delimiter = ';' | ',' | '\t'

export type RequiredColumn = (typeof REQUIRED_COLUMNS)[number]

export interface PatientImportParse {
  ok: true
  rows: PatientImportRow[]
  errors: PatientImportRowError[]
  delimiter: Delimiter
  /** Header columns we did not recognise — shown, never silently dropped. */
  ignoredColumns: string[]
}

export interface PatientImportFileError {
  ok: false
  code: PatientImportFileErrorCode
  /** For `missing-columns`: which required columns were not found. */
  missing?: RequiredColumn[]
  /** For `month-first-dates`: the first date that cannot be read otherwise. */
  example?: { line: number; value: string }
}

/** Hard ceiling — row N+1 fails the whole parse (never a silent truncation). */
export const PATIENT_IMPORT_MAX_ROWS = 5000

const MAX_FIELD_LENGTH = 120

/** Canonical column names, with the aliases an Excel export actually uses. */
const COLUMN_ALIASES: Record<string, string[]> = {
  family: ['family', 'family_name', 'nom', 'nom_de_famille'],
  given: ['given', 'given_names', 'prenom', 'prénom', 'prenoms', 'prénoms'],
  gender: ['gender', 'sex', 'sexe', 'genre'],
  birth_date: ['birth_date', 'birthdate', 'date_naissance', 'date_de_naissance', 'naissance', 'ddn'],
  phone: ['phone', 'telephone', 'téléphone', 'tel', 'tél'],
  village: ['village'],
  commune: ['commune', 'quartier'],
}

const REQUIRED_COLUMNS = ['family', 'given', 'gender', 'birth_date'] as const

const GENDER_VALUES: Record<string, AdministrativeGender> = {
  m: 'male',
  h: 'male',
  male: 'male',
  homme: 'male',
  masculin: 'male',
  f: 'female',
  female: 'female',
  femme: 'female',
  feminin: 'female',
  féminin: 'female',
  a: 'other',
  autre: 'other',
  other: 'other',
  x: 'other',
  u: 'unknown',
  unknown: 'unknown',
  inconnu: 'unknown',
  nsp: 'unknown',
}

function normalizeHeader(cell: string): string {
  return cell.trim().toLowerCase().replace(/\s+/g, '_')
}

function canonicalColumn(header: string): string | null {
  const normalized = normalizeHeader(header)
  for (const [canonical, aliases] of Object.entries(COLUMN_ALIASES)) {
    if (aliases.includes(normalized)) return canonical
  }
  return null
}

/** Split one CSV line; `""` escapes a quote. Embedded newlines are out of scope. */
function splitCsvLine(line: string, delimiter: Delimiter): string[] {
  const cells: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        current += char
      }
    } else if (char === '"') {
      inQuotes = true
    } else if (char === delimiter) {
      cells.push(current)
      current = ''
    } else {
      current += char
    }
  }
  cells.push(current)
  return cells.map((c) => c.trim())
}

/**
 * Excel-FR exports with `;`, anglophone tools with `,`, "Unicode text" with tabs — decided on the
 * header line.
 */
function detectDelimiter(headerLine: string): Delimiter {
  const count = (d: Delimiter) => headerLine.split(d).length
  const [best] = ([';', ',', '\t'] as const).toSorted((a, b) => count(b) - count(a))
  return best
}

/**
 * The first date that only reads month first, when no other reads only day first: the spreadsheet
 * wrote `5/14/1990`, and its `5/4/1990` is 4 May. One such date among day-first ones is a mistyped
 * line, refused on its own.
 */
function monthFirstExample(cells: readonly { line: number; value: string }[]) {
  let example: { line: number; value: string } | undefined
  for (const { line, value } of cells) {
    const parts = /^(\d{1,2})\/(\d{1,2})\/\d{4}$/.exec(value.trim())
    if (!parts) continue
    const [first, second] = [Number(parts[1]), Number(parts[2])]
    if (first > 12) return undefined
    if (second > 12) example ??= { line, value }
  }
  return example
}

/** `2,23761E+10`: the spreadsheet rounded the number, its last digits are gone. */
const ROUNDED_NUMBER = /^\d+([.,]\d+)?E\+?\d+$/i

function isValidCalendarDay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/**
 * Exact date (ISO or `DD/MM/YYYY`), month (`MM/YYYY`), or year (`YYYY`). Anything else —
 * including impossible/future dates — is a row error, never a guess.
 */
export function parseBirthDateCell(raw: string, today: Date): CanonicalBirthDate | null {
  const value = raw.trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  const french = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (iso || french) {
    const year = Number(iso ? iso[1] : french![3])
    const month = Number(iso ? iso[2] : french![2])
    const day = Number(iso ? iso[3] : french![1])
    if (!isPlausibleYear(year, today)) return null
    if (!isValidCalendarDay(year, month, day)) return null
    const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    if (Date.parse(`${date}T00:00:00Z`) > today.getTime()) return null
    return canonicalizeBirthDate({ precision: 'day', date }, today)
  }
  const monthOnly = /^(\d{1,2})\/(\d{4})$/.exec(value)
  if (monthOnly) {
    const month = Number(monthOnly[1])
    const year = Number(monthOnly[2])
    if (!isPlausibleYear(year, today) || month < 1 || month > 12) return null
    return canonicalizeBirthDate({ precision: 'month', year, month }, today)
  }
  const yearOnly = /^(\d{4})$/.exec(value)
  if (yearOnly) {
    const year = Number(yearOnly[1])
    if (!isPlausibleYear(year, today)) return null
    return canonicalizeBirthDate({ precision: 'year', year }, today)
  }
  return null
}

export function parsePatientImportCsv(
  text: string,
  today: Date = new Date(),
): PatientImportParse | PatientImportFileError {
  const lines = text.split(/\r\n|\r|\n/)
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop()
  if (lines.length === 0 || lines[0].trim() === '') return { ok: false, code: 'empty' }

  const delimiter = detectDelimiter(lines[0])
  const headerCells = splitCsvLine(lines[0], delimiter)
  const columnOf = new Map<number, string>()
  const ignoredColumns: string[] = []
  headerCells.forEach((cell, index) => {
    const canonical = canonicalColumn(cell)
    if (canonical !== null) columnOf.set(index, canonical)
    else if (cell !== '') ignoredColumns.push(cell)
  })
  const present = new Set(columnOf.values())
  const missing = REQUIRED_COLUMNS.filter((c) => !present.has(c))
  if (missing.length > 0) return { ok: false, code: 'missing-columns', missing }

  const dataLines = lines.slice(1).map((content, i) => ({ content, line: i + 2 }))
  const nonEmpty = dataLines.filter(({ content }) => content.trim() !== '')
  if (nonEmpty.length > PATIENT_IMPORT_MAX_ROWS) return { ok: false, code: 'too-many-rows' }

  const read = nonEmpty.map(({ content, line }) => {
    const cells = splitCsvLine(content, delimiter)
    return {
      line,
      value: (name: string): string => {
        for (const [index, canonical] of columnOf) {
          if (canonical === name) return cells[index]?.trim() ?? ''
        }
        return ''
      },
    }
  })
  const example = monthFirstExample(
    read.map(({ line, value }) => ({ line, value: value('birth_date') })),
  )
  if (example) return { ok: false, code: 'month-first-dates', example }

  const rows: PatientImportRow[] = []
  const errors: PatientImportRowError[] = []
  for (const { line, value } of read) {
    const family = value('family')
    const givenRaw = value('given')
    const genderRaw = value('gender')
    const birthRaw = value('birth_date')
    const phone = value('phone').replace(/\s+/g, '')
    const village = value('village')
    const commune = value('commune')

    if (family === '') {
      errors.push({ line, code: 'missing-family' })
      continue
    }
    if (givenRaw === '') {
      errors.push({ line, code: 'missing-given' })
      continue
    }
    const tooLong = [family, givenRaw, phone, village, commune].find((v) => v.length > MAX_FIELD_LENGTH)
    if (tooLong !== undefined) {
      errors.push({ line, code: 'field-too-long', detail: tooLong.slice(0, 40) })
      continue
    }
    const gender = GENDER_VALUES[genderRaw.trim().toLowerCase()]
    if (gender === undefined) {
      errors.push({ line, code: 'bad-gender', detail: genderRaw })
      continue
    }
    const birth = parseBirthDateCell(birthRaw, today)
    if (birth === null) {
      errors.push({ line, code: 'bad-birth-date', detail: birthRaw })
      continue
    }

    if (ROUNDED_NUMBER.test(phone)) {
      errors.push({ line, code: 'bad-phone', detail: phone })
      continue
    }

    rows.push({
      line,
      family,
      given: givenRaw.split(/\s+/).filter(Boolean),
      gender,
      birth,
      phone: phone === '' ? undefined : phone,
      village: village === '' ? undefined : village,
      commune: commune === '' ? undefined : commune,
    })
  }

  return { ok: true, rows, errors, delimiter, ignoredColumns }
}
