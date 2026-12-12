import type { KenelafiaDB } from '@/repo/db/schema'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import { nowIso } from '@/core/clock'
import { buildPatientSummary, type FhirDocument } from '@/fhir/patientSummary'
import { S, getActiveLocale } from '@/i18n'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { isSensitiveEncounter } from '@kenelafia/domain/sensitiveEncounter'
import type { Patient } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { listActivePatientAllergies } from './allergies'
import { isActiveCondition, listPatientConditions } from './conditions'
import { requireExportReason } from './exportReason'
import { tracePatientExport, type FhirExportContext } from './fhirExport'
import { listPatientImmunizations } from './immunizations'
import { listActivePatientMedicationStatements } from './medicationStatements'
import { mergedAliasIds } from './patients'
import { getCurrentPregnancy } from './pregnancy'
import { listPatientCurrentPrescriptions } from './prescriptions'
import type { Repositories } from './repositories'

/**
 * Reads what the International Patient Summary says of one patient and builds the document
 * (`fhir/patientSummary.ts`). Identifying data leaving the facility, so it goes through the same gate
 * as the whole record (`fhirExport.ts`): the `data:export` permission before any read, a reason, and
 * a trace without which nothing leaves.
 *
 * A sensitive visit never leaves its establishment, and neither does what was noted during one,
 * whoever exports: the summary is made to be read elsewhere, by people this facility does not know.
 * The export dialog says so beforehand.
 */
export async function exportPatientSummary(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  ctx: FhirExportContext,
): Promise<{ patient: Patient; document: FhirDocument }> {
  assertPermissionForContext(ctx, 'data:export')
  const justification = requireExportReason(ctx.reason)

  const patient = await repos.patients.get(patientId)
  if (!patient) throw new Error(`Record not found: ${patientId}`)
  const site = (await db.singletons.get(SINGLETON.site)) as SiteSingleton | undefined
  if (!site)
    throw new Error('This workstation belongs to no facility: the summary would have no author.')

  const [sensitive, conditions, allergies, prescriptions, statements, immunizations, pregnancy] =
    await Promise.all([
      sensitiveVisitIds(db, patientId),
      listPatientConditions(db, repos, patientId),
      listActivePatientAllergies(db, repos, patientId),
      listPatientCurrentPrescriptions(db, repos, patientId),
      listActivePatientMedicationStatements(db, repos, patientId),
      listPatientImmunizations(db, repos, patientId),
      getCurrentPregnancy(db, repos, patientId),
    ])
  const mayLeave = <T extends { encounterId?: string }>(rows: readonly T[]): T[] =>
    rows.filter((row) => row.encounterId == null || !sensitive.has(row.encounterId))

  const problems = mayLeave(conditions)
  const disclose = mayDiscloseDiagnosisCodes()
  const document = buildPatientSummary(
    {
      patient,
      facility: { id: site.siteId, name: site.name },
      activeProblems: problems.filter(isActiveCondition),
      pastProblems: problems.filter(
        (c) =>
          c.clinicalStatus === 'resolved' &&
          c.verificationStatus !== 'entered-in-error' &&
          c.verificationStatus !== 'refuted',
      ),
      activeAllergies: mayLeave(allergies),
      currentPrescriptions: mayLeave(prescriptions),
      externalTreatments: mayLeave(statements),
      pregnancy,
      immunizations: mayLeave(immunizations).filter((im) => im.status === 'completed'),
      at: nowIso(),
      language: getActiveLocale(),
      texts: S.patientSummaryDocument,
    },
    { emitStandardDiagnosisCodes: disclose, emitCandidateCodings: disclose },
  )

  await tracePatientExport(db, repos, ctx.actor, patient, justification)
  return { patient, document }
}

/** Visits marked sensitive in the merged record, deleted ones included: their rows may remain. */
async function sensitiveVisitIds(db: KenelafiaDB, patientId: string): Promise<ReadonlySet<string>> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const visits = await db.encounters
    .where('[del+patientId]')
    .anyOf(
      aliasIds.flatMap((id): [number, string][] => [
        [0, id],
        [1, id],
      ]),
    )
    .toArray()
  return new Set(visits.filter(isSensitiveEncounter).map((v) => v.id))
}
