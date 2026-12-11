import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Merging two records is non-destructive (`repo/patients.ts`): the loser is tombstoned with
 * `mergedInto`, but its Encounters, Observations, Consents and the rest keep their own
 * `patientId` — nothing is repointed. Every patient-scoped read must therefore widen to
 * `mergedAliasIds(db, survivorId)` before hitting the index, or data recorded under the merged-away
 * id silently vanishes from the survivor's record — no error, no warning, just missing history.
 *
 * This sweep flags any file that queries the `[del+patientId]` index without calling
 * `mergedAliasIds`.
 */

/** The Dexie index that means "rows belonging to one patient". */
const PATIENT_INDEX = '[del+patientId]'
const SWEEP_CALL = 'mergedAliasIds'

/**
 * Files that query the patient index without widening. Two reasons qualify:
 *
 *   (a) Widening would be wrong — it would break something specific and nameable.
 *   (b) There is no survivor id to widen from: the ids are read off the very rows being filtered,
 *       so `mergedAliasIds` would union aliases nothing in the query asked about. A (b) entry must
 *       say what keeps both sides on the same id, pinned by a test.
 */
const ALLOWLIST: Record<string, string> = {
  'fhirExport.ts':
    '(a) — deliberate and documented in the file itself (lines 20 and 58): a FHIR bundle must be ' +
    'referentially coherent, so every resource has to carry the SAME subject reference. Widening ' +
    'would emit resources pointing at a patient id absent from the bundle.',
  'prescriptionDispensing.ts':
    '(b) — `billedMovementIds` looks invoices up by the patient ids it read OFF THE DISPENSE ' +
    'MOVEMENTS it is filtering (#66), never by a survivor id handed in from a screen. A merge ' +
    'repoints no row, so a movement and the invoice that bills it keep the SAME patient id: the ' +
    'write path refuses any other pairing (`DispenseBillingPatientMismatchError`), and the cash ' +
    'desk bills under the id it read on the row. Pinned by "cash queue across a record merge" in ' +
    '`prescriptionDispensing.test.ts`: lose that agreement and the billed set comes back empty for ' +
    'a merged-away record, so the cash desk offers a paid dispensation again — a second charge.',
}

const REPO_DIR = new URL('.', import.meta.url).pathname
const SELF = 'mergeAliasSweep.test.ts'

/** Strips comments: a file that only discusses the index or the sweep is not doing either. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

function repoModules(): string[] {
  return readdirSync(REPO_DIR, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.ts') && !/\.test\.tsx?$/.test(e.name))
    .map((e) => join(REPO_DIR, e.name))
}

describe('architectural sweep: patient-scoped reads union over merge aliases', () => {
  it('no repository module queries the patient index without widening', () => {
    const modules = repoModules()
    // Guards the sweep itself: a walk that found nothing would pass in silence.
    expect(modules.length).toBeGreaterThan(15)

    const queriers = modules.filter((f) => code(readFileSync(f, 'utf8')).includes(PATIENT_INDEX))
    // And guards the detector: if the index name is ever renamed, this sweep would quietly stop
    // matching anything and keep passing.
    expect(queriers.length).toBeGreaterThan(8)

    const offenders: string[] = []
    for (const file of queriers) {
      const rel = relative(REPO_DIR, file)
      if (rel === SELF) continue
      if (ALLOWLIST[rel]) continue
      if (!code(readFileSync(file, 'utf8')).includes(SWEEP_CALL)) offenders.push(rel)
    }

    expect(
      offenders,
      `These read rows by \`${PATIENT_INDEX}\` without calling \`${SWEEP_CALL}\`, so after a record ` +
        'merge they return only the survivor’s own rows and silently omit everything captured under ' +
        'the record that was merged away — half a clinical history, with no error and nothing to see. ' +
        `Widen the query the way \`observationSeries\` does (repo/clinical.ts), or, if widening is ` +
        'genuinely wrong here, add the file to ALLOWLIST with the reason.',
    ).toEqual([])
  })

  it('every allowlisted module still queries the index and still avoids the sweep', () => {
    // An exemption that no longer applies is worse than none: it silently covers whatever the file
    // becomes next.
    for (const [rel, reason] of Object.entries(ALLOWLIST)) {
      const source = code(readFileSync(join(REPO_DIR, rel), 'utf8'))
      expect(source.includes(PATIENT_INDEX), `${rel} no longer queries the patient index`).toBe(true)
      expect(
        source.includes(SWEEP_CALL),
        `${rel} now widens over aliases — drop its ALLOWLIST entry (${reason})`,
      ).toBe(false)
    }
  })
})
