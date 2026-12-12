import type { Repositories } from './repositories'
import type { WriteContext, Draft } from './repository'
import type { PatientIndex } from './patientIndex'
import type { PatientImportRow } from '@kenelafia/domain/patientImport'
import type { Patient } from '@kenelafia/domain/entities'
import { nationalPhone, normalizeName, onlyDigits } from '@/core/phonetics'

/**
 * Patient CSV import — the write half. Every row goes through `repos.patients.create`, the
 * exact path the registration form uses: sealing, readableId allocation and the access journal
 * all behave as if a clerk had typed the record.
 *
 * Duplicate policy: a line that says the same person as a record on every point ({@link sameLine})
 * is skipped and reported with the existing readable id, so that a file imported twice creates
 * nobody twice. Everybody else is imported, and flagged when they resemble a record: homonyms and
 * twins are common where surnames concentrate (Traoré, Diallo…), and a resemblance, however strong,
 * is not a reason to leave a real patient out. The in-app duplicate review decides.
 */

/** A line of the file and the record it became, or the one that was already there. */
interface ImportedLine {
  line: number
  readableId: string
}

export interface PatientImportOutcome {
  created: number
  skippedExactDuplicates: ImportedLine[]
  /** Created, and resembling another record: the merge panel of the chart is the arbiter. */
  possibleDuplicates: ImportedLine[]
  /**
   * Rows whose write threw. The loop continues so one bad row does not abandon the rest of the
   * batch, and the count is reported rather than swallowed.
   */
  failedLines: number[]
}

/** The two forms disagree on a question both answered. */
const differ = (a: string | undefined, b: string | undefined, read: (v: string) => string): boolean =>
  Boolean(a && b) && read(a!) !== read(b!)

/**
 * The line and the record are one person: the same names, sex and birth date. A date known by its
 * year is shared by namesakes, so there the phone and the place must not tell them apart either.
 */
function sameLine(row: PatientImportRow, patient: Patient): boolean {
  if (
    normalizeName(row.family) !== patient.familyNormalized ||
    normalizeName(row.given.join(' ')) !== patient.givenNormalized ||
    onlyDigits(row.given.join(' ')) !== onlyDigits(patient.given.join(' ')) ||
    row.gender !== patient.gender ||
    row.birth.birthDate !== patient.birthDate ||
    row.birth.birthDatePrecision !== patient.birthDatePrecision
  ) {
    return false
  }
  return (
    row.birth.birthDatePrecision === 'day' ||
    !(
      differ(row.phone, patient.phone, nationalPhone) ||
      differ(row.village, patient.village, normalizeName) ||
      differ(row.commune, patient.commune, normalizeName)
    )
  )
}

export async function importPatients(
  deps: { repos: Repositories; index: PatientIndex },
  rows: PatientImportRow[],
  ctx: WriteContext,
  onProgress?: (done: number, total: number) => void,
): Promise<PatientImportOutcome> {
  const outcome: PatientImportOutcome = {
    created: 0,
    skippedExactDuplicates: [],
    possibleDuplicates: [],
    failedLines: [],
  }
  let done = 0
  for (const row of rows) {
    const candidates = deps.index.findDuplicates({
      family: row.family,
      given: row.given,
      birthDate: row.birth.birthDate,
      birthDatePrecision: row.birth.birthDatePrecision,
      gender: row.gender,
      phone: row.phone,
    })
    const known = candidates.find((c) => sameLine(row, c.patient))
    if (known !== undefined) {
      outcome.skippedExactDuplicates.push({
        line: row.line,
        readableId: known.patient.readableId,
      })
      done += 1
      onProgress?.(done, rows.length)
      continue
    }

    const fields = {
      family: row.family,
      given: row.given,
      gender: row.gender,
      birthDate: row.birth.birthDate,
      birthDatePrecision: row.birth.birthDatePrecision,
      birthDateEstimated: row.birth.birthDateEstimated,
      birthDateRaw: row.birth.birthDateRaw,
      phone: row.phone,
      village: row.village,
      commune: row.commune,
    } as Draft<Patient, never>
    try {
      const saved = await deps.repos.patients.create(fields, ctx)
      deps.index.apply(saved)
      outcome.created += 1
      if (candidates.length > 0) {
        outcome.possibleDuplicates.push({ line: row.line, readableId: saved.readableId })
      }
    } catch {
      outcome.failedLines.push(row.line)
    }
    done += 1
    onProgress?.(done, rows.length)
  }
  return outcome
}
