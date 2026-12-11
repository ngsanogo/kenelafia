import type { Repositories } from './repositories'
import type { WriteContext, Draft } from './repository'
import type { PatientIndex } from './patientIndex'
import type { PatientImportRow } from '@kenelafia/domain/patientImport'
import type { Patient } from '@kenelafia/domain/entities'

/**
 * Patient CSV import — the write half. Every row goes through `repos.patients.create`, the
 * exact path the registration form uses: sealing, readableId allocation and the access journal
 * all behave as if a clerk had typed the record.
 *
 * Duplicate policy: an exact name match with the same birth date is skipped and reported with
 * the existing readable id, since re-importing it would only manufacture a duplicate. Everything
 * else — including an exact name with a different birth date — is imported and flagged, because
 * homonyms are common where surnames concentrate (Traoré, Diallo…) and skipping on name alone
 * would silently drop a real patient. The in-app duplicate review decides.
 */

interface PatientImportSkip {
  line: number
  existingReadableId: string
}

export interface PatientImportOutcome {
  created: number
  skippedExactDuplicates: PatientImportSkip[]
  /** Imported anyway; the duplicate-review screen is the arbiter. */
  possibleDuplicateLines: number[]
  /**
   * Rows whose write threw. The loop continues so one bad row does not abandon the rest of the
   * batch, and the count is reported rather than swallowed.
   */
  failedLines: number[]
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
    possibleDuplicateLines: [],
    failedLines: [],
  }
  let done = 0
  for (const row of rows) {
    const candidates = deps.index.findDuplicates({
      family: row.family,
      given: row.given,
      birthDate: row.birth.birthDate,
      phone: row.phone,
    })
    const exact = candidates.find(
      (c) => c.match.level === 'exact' && c.patient.birthDate === row.birth.birthDate,
    )
    if (exact !== undefined) {
      outcome.skippedExactDuplicates.push({
        line: row.line,
        existingReadableId: exact.patient.readableId,
      })
      done += 1
      onProgress?.(done, rows.length)
      continue
    }
    if (candidates.some((c) => c.match.level !== null)) {
      outcome.possibleDuplicateLines.push(row.line)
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
    } catch {
      outcome.failedLines.push(row.line)
    }
    done += 1
    onProgress?.(done, rows.length)
  }
  return outcome
}
