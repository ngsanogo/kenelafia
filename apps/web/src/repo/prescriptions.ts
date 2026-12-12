import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from './repositories'
import type { MedicationLine, MedicationStatement, Prescription } from '@kenelafia/domain/entities'
import type { WriteContext } from './repository'
import { assertPermissionForContext } from '@kenelafia/api-contract'
import { nowIso } from '@/core/clock'
import { sealContent, verifySeal } from './documentSeal'
import { EntityNotFoundError } from '@kenelafia/domain/errors'
import {
  isPrescribableLine,
  isPrescriptionExpired,
  isTreatmentOngoing,
} from '@kenelafia/domain/prescription'
import { externalTreatmentLine } from '@kenelafia/domain/medicationReconciliation'
import {
  checkPrescriptionSafety,
  hasBlockingFinding,
  safetyRulesAt,
  type PatientSafetyContext,
  type SafetyFinding,
} from '@kenelafia/domain/prescriptionSafety'
import { listActivePatientAllergies } from './allergies'
import { listActivePatientMedicationStatements } from './medicationStatements'
import { lastKnownWeightKg } from './clinical'
import { getCurrentPregnancy } from './pregnancy'
import { logAccess, type AccessActor } from './accessLog'
import { mergedAliasIds, resolveMerged, survivorIdOf } from './patients'
import { reportEvent } from '@/core/observability'
import { ageYears } from '@kenelafia/domain/birthDate'
import { gestationalAge } from '@/clinical/obstetric'
import { clinicalSafetyDisabled } from '@/demo/config'
import { signedDrugInteractions } from '@/clinical/signedSafetyCatalog'

/**
 * Audit context for a safety override, mirroring `MergePatientsAudit` rather than inventing a second
 * shape. `actor` is optional — `ctx` already carries site/device/user/role, so its absence degrades
 * the readable name on the audit screen, never the trace itself. The override reason, clinical free
 * text that may name a drug and an allergy, is sealed with the repositories' key.
 */
export interface PrescribeAudit {
  actor?: AccessActor
}

/**
 * Prescription (e-prescribing) — create a structured prescription, cancel it, list active/patient
 * prescriptions. A prescription carries its medication `lines` in-line. Guarded by
 * `prescription:write`.
 *
 * ⛔ §7 STOP POINT (MEDICAL LOGIC). The posology on each line is entered by the prescriber; the app
 * suggests none. An allergy cross-check runs, then a dose/weight/age check, then a pregnancy
 * contraindication check (all in `domain/prescriptionSafety.ts`, all awaiting clinical validation).
 * There is still deliberately no drug–drug interaction check.
 *
 * The safety check lives here, not in the repository, because it is a decision taken at prescribing
 * time by this prescriber on this workstation — not an invariant of the stored data. A prescription
 * arriving through replication (`sync/pull.ts` writes straight to Dexie) must not be re-evaluated:
 * it was already checked where it was written, and refusing it here would silently drop another
 * site's record.
 */

export interface PrescribeInput {
  patientId: string
  /** Medication lines with their entered posology (`dispensedQuantity` is filled later, not here). */
  lines: Omit<MedicationLine, 'dispensedQuantity'>[]
  encounterId?: string
  notes?: string
  prescribedAt?: string
  /**
   * Reason the prescriber gives for proceeding despite a blocking finding. Required — and required
   * to be non-empty — for such a prescription to be written at all. An alert that can be dismissed
   * with a click teaches people to click; one that demands a sentence makes them think, and leaves
   * something answerable behind.
   */
  safetyOverrideReason?: string
}

export class EmptyPrescriptionError extends Error {
  readonly code = 'EMPTY_PRESCRIPTION'
  constructor() {
    super('A prescription needs at least one line with a medication and a posology.')
    this.name = 'EmptyPrescriptionError'
  }
}

/** Raised when a blocking safety finding is not accompanied by a written override reason. */
export class PrescriptionSafetyError extends Error {
  readonly code = 'PRESCRIPTION_SAFETY_BLOCKED'
  constructor(readonly findings: readonly SafetyFinding[]) {
    super('Prescription blocked by a safety finding; a written override reason is required.')
    this.name = 'PrescriptionSafetyError'
  }
}

/** Raised when a revision targets a prescription that is no longer active (cancelled or completed). */
export class PrescriptionNotRevisableError extends Error {
  readonly code = 'PRESCRIPTION_NOT_REVISABLE'
  constructor(
    readonly prescriptionId: string,
    readonly status: string,
  ) {
    super(`Prescription ${prescriptionId} is ${status}, not active; re-prescribe instead of revising.`)
    this.name = 'PrescriptionNotRevisableError'
  }
}

/** Raised when a prescription has already been revised (a successor already supersedes it). */
export class PrescriptionAlreadyRevisedError extends Error {
  readonly code = 'PRESCRIPTION_ALREADY_REVISED'
  constructor(readonly prescriptionId: string) {
    super(`Prescription ${prescriptionId} has already been revised.`)
    this.name = 'PrescriptionAlreadyRevisedError'
  }
}

/**
 * The prescribed lines no longer match the seal stamped when the prescription was issued.
 *
 * Every prescription is sealed at issue (`writePrescription`), and its lines are sealed fields a
 * DEK-holding insider could rewrite inside the envelope. Acting on such a row — dispensing it, or
 * revising it, which would re-seal the altered lines under the reviser's name — would launder content
 * the prescriber never signed. Both refuse: the prescriber re-issues the prescription from scratch.
 */
export class PrescriptionSealBrokenError extends Error {
  readonly code = 'PRESCRIPTION_SEAL_BROKEN'
  constructor() {
    super('The prescription no longer matches its seal; it cannot be dispensed or revised.')
    this.name = 'PrescriptionSealBrokenError'
  }
}

/**
 * Most specific human token for a blocking finding, for the override audit label — the allergen, else
 * the contraindicated class, else the finding kind. Keeps the opposable §7 trace readable across all
 * three barriers (allergy, dose, pregnancy) rather than degrading a dose or pregnancy override to a
 * bare code.
 */
function blockingFindingToken(f: SafetyFinding): string {
  return f.allergenLabel ?? f.allergenCode ?? f.pregnancyClassLabel ?? f.interactionLabel ?? f.kind
}

/**
 * The patient facts the safety barrier reads: age (from `birthDate`), last known weight, and the
 * ongoing pregnancy with its current gestational age. A missing patient, weight or pregnancy resolves
 * to an `undefined` field — not an error — so the barrier emits the relevant `*-unverifiable` finding
 * (or none) rather than refusing a prescription because data has not been captured yet. A read that
 * throws is left to propagate, the same fail-closed choice the allergy read makes just above it.
 */
async function readPatientSafetyContext(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<PatientSafetyContext> {
  const patient = await resolveMerged(repos, patientId)
  const pregnancy = await getCurrentPregnancy(db, repos, patientId)
  return {
    ageYears: patient ? ageYears(patient.birthDate) : undefined,
    weightKg: await lastKnownWeightKg(db, repos, patientId),
    // Presence marks the ongoing pregnancy; gestational age is computed from its LMP against today,
    // and stays undefined when the pregnancy carries none (→ `pregnancy-unverifiable` downstream).
    pregnancy: pregnancy
      ? {
          gestationalAgeWeeks: pregnancy.lmp
            ? gestationalAge(pregnancy.lmp, nowIso())?.weeks
            : undefined,
        }
      : undefined,
  }
}

/**
 * Create a prescription (status `active`).
 *
 * Throws `EmptyPrescriptionError` if no line carries both a medication and a posology, and
 * `PrescriptionSafetyError` if a blocking finding is raised without an override reason. Fail-closed:
 * if the allergy list cannot be read, the prescription is refused rather than written unchecked —
 * "I could not verify" must never be served as "nothing to report".
 */
export async function prescribe(
  db: KenelafiaDB,
  repos: Repositories,
  input: PrescribeInput,
  ctx: WriteContext,
  audit?: PrescribeAudit,
): Promise<Prescription> {
  return writePrescription(db, repos, input, ctx, undefined, audit)
}

/**
 * Shared write core for a first issue (`prescribe`, `supersedes === undefined`) and a chained
 * revision (`revisePrescription`, `supersedes === <previous id>`). Both run the same safety barrier
 * and seal the same content — a revision is a fresh clinical decision and must be checked like any
 * other. The only difference is the `supersedes` link the new row carries; the previous prescription
 * is never touched.
 */
async function writePrescription(
  db: KenelafiaDB,
  repos: Repositories,
  input: PrescribeInput,
  ctx: WriteContext,
  supersedes: string | undefined,
  audit?: PrescribeAudit,
): Promise<Prescription> {
  assertPermissionForContext(ctx, 'prescription:write')
  const lines = input.lines.filter(isPrescribableLine)
  if (lines.length === 0) throw new EmptyPrescriptionError()

  const allergies = await listActivePatientAllergies(db, repos, input.patientId)
  const patientContext = await readPatientSafetyContext(db, repos, input.patientId)
  const ongoingLines = await listPatientOngoingLines(db, repos, input.patientId, {
    excludePrescriptionId: supersedes,
  })
  // Go-live Option B: medical director may disable unvalidated CDS entirely rather than ship draft rules.
  const findings = clinicalSafetyDisabled()
    ? []
    : checkPrescriptionSafety(lines, allergies, patientContext, {
        interactions: signedDrugInteractions(),
        ongoingLines,
      })
  const override = input.safetyOverrideReason?.trim()
  const blocked = hasBlockingFinding(findings)
  if (blocked && !override) {
    // Counts the refusal too, not just the override, so the alert's effectiveness can be measured
    // in both directions. A counter and not `logAccess`: refusing to write is not an access to a
    // record, and telemetry carries no patient and expires, unlike the sealed journal.
    for (const rule of safetyRulesAt(findings, 'blocking')) {
      reportEvent('prescription.safety_blocked', { role: ctx.role ?? undefined, rule })
    }
    throw new PrescriptionSafetyError(findings)
  }

  // The trace goes first — `logAccess`, not `logAccessBestEffort` — so a failed trace aborts the
  // prescription rather than allow a silent, untraced override. The worst case is then a harmless
  // orphan trace against a prescription that was never written. It targets the patient, not the
  // yet-unwritten prescription id, since that is what an incident review asks about.
  if (blocked && override) {
    await logAccess(
      db,
      {
        actor: audit?.actor ?? {
          siteId: ctx.siteId,
          deviceId: ctx.deviceId,
          userId: ctx.userId,
          role: ctx.role ?? undefined,
        },
        action: 'safety-override',
        targetType: 'Patient',
        targetId: input.patientId,
        targetLabel: findings
          .filter((f) => f.severity === 'blocking')
          .map((f) => `${f.lineLabel} ⚠ ${blockingFindingToken(f)}`)
          .join(' ; '),
        reason: override,
        emergency: true,
      },
      repos.keyProvider,
    )
    // After the trace, never before: `logAccess` throwing aborts the prescription, and a counter
    // incremented first would report an override that never happened.
    for (const rule of safetyRulesAt(findings, 'blocking')) {
      reportEvent('prescription.safety_overridden', { role: ctx.role ?? undefined, rule })
    }
  }

  const prescribedAt = input.prescribedAt ?? nowIso()
  const prescribedLines = lines.map((l) => ({ ...l }))
  // The prescription is the most-forged clinical document; sealing it at issue means an altered
  // line stops matching.
  const seal = await sealContent(
    repos,
    ctx,
    signablePrescription({
      patientId: input.patientId,
      prescriberId: ctx.userId,
      prescribedAt,
      lines: prescribedLines,
    }),
  )

  return repos.prescriptions.create(
    {
      patientId: input.patientId,
      prescribedAt,
      status: 'active',
      prescriberId: ctx.userId,
      lines: prescribedLines,
      encounterId: input.encounterId,
      notes: input.notes,
      seal,
      // Present only for a revision: the previous prescription this one replaces (never on a first
      // issue). `signablePrescription` deliberately excludes it, like `status` — the chain link is a
      // later lifecycle fact, not part of what the prescriber signed.
      supersedes,
    },
    ctx,
  )
}

/**
 * Revise a prescription: create a new prescription that `supersedes` the given one, leaving the
 * original untouched (append-only chaining: what was signed stays readable as signed). Refuses
 * if the original is missing, is not active (re-prescribe instead), has already been revised, or no
 * longer matches its seal. The new prescription runs the full safety barrier and is sealed like any
 * first issue.
 *
 * A superseded prescription drops out of `listActivePrescriptions` because a successor now points at
 * it — never a status flip on the old row, so it stays correct even if the revision is later
 * cancelled.
 */
export async function revisePrescription(
  db: KenelafiaDB,
  repos: Repositories,
  prescriptionId: string,
  input: PrescribeInput,
  ctx: WriteContext,
  audit?: PrescribeAudit,
): Promise<Prescription> {
  assertPermissionForContext(ctx, 'prescription:write')
  const original = await repos.prescriptions.get(prescriptionId)
  if (!original) throw new EntityNotFoundError('Prescription', prescriptionId)
  if (original.status !== 'active')
    throw new PrescriptionNotRevisableError(prescriptionId, original.status)
  if (await isPrescriptionSuperseded(db, prescriptionId)) {
    throw new PrescriptionAlreadyRevisedError(prescriptionId)
  }
  // The revision is prefilled from the original's lines and sealed under the reviser's name: an
  // original whose lines no longer match its seal would have its tampered content re-signed.
  if (!(await verifyPrescriptionSeal(original))) throw new PrescriptionSealBrokenError()
  return writePrescription(
    db,
    repos,
    // The original's patient, never the caller's, on the record that stands for it now; the caller
    // supplies the revised lines and notes.
    { ...input, patientId: await survivorIdOf(db, original.patientId) },
    ctx,
    prescriptionId,
    audit,
  )
}

/**
 * Signable projection of a prescription — exactly what the prescriber commits to.
 *
 * Who, for whom, when, and every prescribed line with its posology, the structured dose included. Not `status`, and not
 * `dispensedQuantity`: cancelling a prescription or dispensing against it are legitimate later acts
 * by other people, and sealing them in would make the pharmacy's normal work look like tampering.
 */
export function signablePrescription(
  p: Pick<Prescription, 'patientId' | 'prescriberId' | 'prescribedAt' | 'lines'>,
): Record<string, unknown> {
  return {
    patientId: p.patientId,
    prescriberId: p.prescriberId,
    prescribedAt: p.prescribedAt,
    lines: p.lines.map((l) => ({
      code: l.code ?? null,
      label: l.label,
      dci: l.dci ?? null,
      strength: l.strength ?? null,
      dosage: l.dosage,
      route: l.route ?? null,
      frequency: l.frequency ?? null,
      durationDays: l.durationDays ?? null,
      quantity: l.quantity ?? null,
      asNeeded: l.asNeeded ?? null,
      instructions: l.instructions ?? null,
      // Sealed only when written: a line without them hashes as it always did, so every prescription
      // issued before the structured dose existed still verifies.
      ...(l.asNeededReason !== undefined ? { asNeededReason: l.asNeededReason } : {}),
      ...(l.dose !== undefined
        ? { dose: { amount: l.dose.amount, unit: l.dose.unit, timesPerDay: l.dose.timesPerDay } }
        : {}),
    })),
  }
}

/** True if the prescribed lines still match the seal stamped when it was issued. */
export async function verifyPrescriptionSeal(p: Prescription): Promise<boolean> {
  return verifySeal(p.seal, signablePrescription(p))
}

/** Cancel a prescription (status `cancelled`, with an optional reason). */
export async function cancelPrescription(
  _db: KenelafiaDB,
  repos: Repositories,
  prescriptionId: string,
  ctx: WriteContext,
  reason?: string,
): Promise<Prescription> {
  assertPermissionForContext(ctx, 'prescription:write')
  return repos.prescriptions.update(
    prescriptionId,
    { status: 'cancelled', cancelledAt: nowIso(), cancelReason: reason },
    ctx,
  )
}

/**
 * Hydrates rows read off a Dexie index — mandatory here: `sealOptions.ts` keeps only `patientId`,
 * `status` and `prescribedAt` cleartext. The medication `lines`, `notes` and `prescriberId` live
 * inside the encrypted envelope, so a raw row carries no medication at all.
 *
 * Selection stays on the cleartext index (no per-status/patient index exists); only decryption is
 * delegated. Sorting is unaffected: `prescribedAt` is cleartext.
 */
async function hydrateAll(repos: Repositories, rows: readonly Prescription[]): Promise<Prescription[]> {
  const full = await repos.prescriptions.hydrateRows(rows)
  return full.filter((rx): rx is Prescription => rx != null)
}

const byNewest = (a: Prescription, b: Prescription): number =>
  a.prescribedAt < b.prescribedAt ? 1 : a.prescribedAt > b.prescribedAt ? -1 : 0

/** True if a later prescription revises (supersedes) this one — the mirror of `isReportSuperseded`. */
export async function isPrescriptionSuperseded(
  db: KenelafiaDB,
  prescriptionId: string,
): Promise<boolean> {
  const successors = await db.prescriptions.where('supersedes').equals(prescriptionId).toArray()
  // A successor of any status supersedes the original (once revised, it stays revised); a soft-deleted
  // successor does not — mirrors `isReportSuperseded`'s `del === 0`.
  return successors.some((s) => s.del === 0)
}

/**
 * Which of these prescription ids a live successor supersedes, resolved in one index scan over
 * `supersedes` (not one query per row). Selection stays on cleartext — `supersedes` is a clearKey — so
 * nothing is decrypted to decide it.
 */
async function supersededIdSet(db: KenelafiaDB, ids: readonly string[]): Promise<Set<string>> {
  const superseded = new Set<string>()
  if (ids.length === 0) return superseded
  const successors = await db.prescriptions
    .where('supersedes')
    .anyOf(ids as string[])
    .toArray()
  for (const s of successors) {
    if (s.del === 0 && s.supersedes) superseded.add(s.supersedes)
  }
  return superseded
}

/**
 * The prescriptions a prescriber may still revise or cancel, most recent first. One dispensed in full
 * has left this board; the patient's own list keeps it until its course ends
 * (`listPatientCurrentPrescriptions`).
 *
 * Bounded, not just `status === 'active'`: two treatments leave without a status flip, one revised by
 * a later prescription (`supersededIdSet`, cleartext), and one whose derived end date
 * (`prescribedAt + longest line duration`) has passed (`isPrescriptionExpired`, needs the sealed
 * `lines` so it filters after hydration). Without this, re-prescribing fer-folates and TPI-SP at
 * every antenatal visit grows the list without bound.
 */
export async function listActivePrescriptions(
  db: KenelafiaDB,
  repos: Repositories,
): Promise<Prescription[]> {
  const rows = await db.prescriptions.where('[del+status]').equals([0, 'active']).toArray()
  const superseded = await supersededIdSet(
    db,
    rows.map((r) => r.id),
  )
  const now = nowIso()
  const live = rows.filter((r) => !superseded.has(r.id))
  return (await hydrateAll(repos, live)).filter((rx) => !isPrescriptionExpired(rx, now)).sort(byNewest)
}

/** A patient's prescription history (merged aliases included), most recent first. */
export async function listPatientPrescriptions(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Prescription[]> {
  const aliasIds = await mergedAliasIds(db, patientId)
  const rows = (
    await Promise.all(
      aliasIds.map((id) => db.prescriptions.where('[del+patientId]').equals([0, id]).toArray()),
    )
  ).flat()
  return (await hydrateAll(repos, rows)).sort(byNewest)
}

/**
 * What the patient takes now, as lines the duplicate and interaction checks compare a draft with:
 * the lines of the other current prescriptions, then the treatments taken outside them. A revision
 * excludes the prescription it replaces (its lines are being rewritten). `externalLabel` names a
 * treatment taken outside for the screen; matching never reads the label when a code or an INN is
 * known.
 */
export async function listPatientOngoingLines(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
  opts: {
    excludePrescriptionId?: string
    externalLabel?: (s: MedicationStatement) => string
  } = {},
): Promise<MedicationLine[]> {
  const [current, external] = await Promise.all([
    listPatientCurrentPrescriptions(db, repos, patientId),
    listActivePatientMedicationStatements(db, repos, patientId),
  ])
  return [
    ...current.filter((rx) => rx.id !== opts.excludePrescriptionId).flatMap((rx) => rx.lines),
    ...external.map((s) => externalTreatmentLine(s, opts.externalLabel?.(s))),
  ]
}

/**
 * The patient's CURRENT treatments: prescriptions (merged aliases included) that no later
 * prescription replaced and whose course has not ended, dispensed or not (`isTreatmentOngoing`).
 * Most recent first.
 */
export async function listPatientCurrentPrescriptions(
  db: KenelafiaDB,
  repos: Repositories,
  patientId: string,
): Promise<Prescription[]> {
  const all = await listPatientPrescriptions(db, repos, patientId)
  const now = nowIso()
  const ongoing = all.filter((rx) => isTreatmentOngoing(rx, now))
  const superseded = await supersededIdSet(
    db,
    ongoing.map((rx) => rx.id),
  )
  return ongoing.filter((rx) => !superseded.has(rx.id))
}
