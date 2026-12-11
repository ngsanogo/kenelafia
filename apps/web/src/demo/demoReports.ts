import type { KenelafiaDB } from '@/repo/db/schema'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import type { Encounter } from '@kenelafia/domain/entities'
import { can } from '@kenelafia/api-contract'
import {
  amendReport,
  coSignReport,
  createReportDraft,
  finalizeReport,
  updateReportDraft,
} from '@/repo/reports'
import { buildConsultationReport } from '@/reports/consultationReport'
import { reportSnapshotFrom } from '@/reports/signedReportView'
import { encounterObservations } from '@/repo/clinical'

/**
 * Signed DEMONSTRATION reports (Reports module): attaches realistic SIGNED reports to
 * FINISHED consultations in the cohort, so the module is visible immediately (narrative + electronic
 * signature + frozen structured snapshot + print), including the co-signature and amendment paths.
 *
 * SOLE OWNER of the report surface: `createReportDraft` has no duplicate guard and nothing in the
 * UI marks a second report as odd, so any other seeder writing reports on an overlapping selection
 * of consultations would silently attach two unrelated signed reports to the same encounter. One
 * function, one partition.
 *
 * ⚠️ SYNTHETIC content: narratives stay GENERIC (no clinical claims) — demo data, like the rest of
 * the cohort.
 */
const DEMO_NARRATIVES: readonly string[] = [
  'Consultation de suivi. Examen clinique sans particularité ce jour. Constantes consignées ci-dessus. Traitement en cours poursuivi. Prochain contrôle programmé selon le calendrier habituel.',
  'Patient revu ce jour. Bonne tolérance de la prise en charge, aucun effet indésirable signalé. Recommandations hygiéno-diététiques rappelées. Conduite à tenir inchangée.',
  'Motif de consultation honoré. Examen et constantes reportés. Éducation thérapeutique renouvelée. Rendez-vous de suivi fixé.',
  'Suivi clinique. Évolution favorable. Poursuite de la prise en charge et surveillance habituelle.',
] as const

export interface DemoReportPlan {
  /**
   * Restricts the pool to these patients — the CURRENT demo cohort.
   *
   * A reload soft-deletes the previous cohort's PATIENTS but leaves their encounters active, so an
   * unrestricted pool is dominated by orphans whose `patients.get` returns nothing. Every slice would
   * then quietly produce zero reports on the second load. Omit only when the caller owns the whole DB
   * (a unit test).
   */
  patientIds?: ReadonlySet<string>
  /** Consultations that get a plain signed report. */
  signed?: number
  /** Consultations whose signed report is then CO-SIGNED by a second senior (needs `cosigner`). */
  cosigned?: number
  /** Consultations whose signed report is then AMENDED with an addendum. */
  amended?: number
  /**
   * Second signatory for the co-signature path. MUST be a different user holding `report:cosign` —
   * a report cannot co-sign itself. When absent, the co-signed slice is skipped and reported in the
   * return value rather than silently dropped.
   */
  cosigner?: WriteContext
}

export interface DemoReportCounts {
  signed: number
  cosigned: number
  amended: number
  /** Why a requested slice produced nothing, if it did. Empty on a complete seed. */
  skipped: string[]
}

/** Finished consultations, most recent first — the pool every slice is cut from. */
async function finishedEncounters(
  repos: Repositories,
  patientIds?: ReadonlySet<string>,
): Promise<Encounter[]> {
  // HYDRATE THEN FILTER: `status` is SEALED on Encounter (only FKs and `periodStart` stay
  // cleartext). Read directly, `e.status === 'finished'` compared `undefined` and kept NO
  // consultation — the demo therefore mounted with no documents or reports, silently. Sorting uses
  // `periodStart`, cleartext.
  return (await repos.encounters.listActive())
    .filter((e) => e.status === 'finished')
    .filter((e) => patientIds == null || patientIds.has(e.patientId))
    .sort((a, b) => (a.periodStart < b.periodStart ? 1 : a.periodStart > b.periodStart ? -1 : 0))
}

/** Draft → finalize, with the frozen structured snapshot the print view renders. */
async function signOne(
  db: KenelafiaDB,
  repos: Repositories,
  enc: Encounter,
  narrative: string,
  ctx: WriteContext,
) {
  const patient = await repos.patients.get(enc.patientId)
  if (!patient) return undefined
  const draft = await createReportDraft(
    db,
    repos,
    { patientId: enc.patientId, encounterId: enc.id, narrative },
    ctx,
  )
  const observations = await encounterObservations(db, repos, enc.id)
  const structured = buildConsultationReport({
    patient,
    encounter: enc,
    observations,
    practitionerName: draft.authorName,
    at: enc.periodStart,
  })
  return finalizeReport(db, repos, draft.id, { contentSnapshot: reportSnapshotFrom(structured) }, ctx)
}

/**
 * Seeds the whole report surface across DISJOINT slices of the finished consultations.
 *
 * Slices are cut from one ordered pool and consumed in sequence, so no consultation ever receives two
 * reports however the counts are tuned.
 */
export async function seedDemoReports(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  plan: DemoReportPlan = {},
): Promise<DemoReportCounts> {
  const counts: DemoReportCounts = { signed: 0, cosigned: 0, amended: 0, skipped: [] }
  const wantSigned = Math.max(0, plan.signed ?? 0)
  const wantAmended = Math.max(0, plan.amended ?? 0)
  let wantCosigned = Math.max(0, plan.cosigned ?? 0)

  if (wantCosigned > 0) {
    if (!plan.cosigner) {
      counts.skipped.push(`cosigned:${wantCosigned} (no second signatory available)`)
      wantCosigned = 0
    } else if (plan.cosigner.userId === ctx.userId) {
      counts.skipped.push(`cosigned:${wantCosigned} (co-signer is the author)`)
      wantCosigned = 0
    } else if (!can(plan.cosigner.role, 'report:cosign')) {
      counts.skipped.push(`cosigned:${wantCosigned} (co-signer lacks report:cosign)`)
      wantCosigned = 0
    }
  }

  const pool = await finishedEncounters(repos, plan.patientIds)
  let cursor = 0
  const take = (n: number): Encounter[] => pool.slice(cursor, (cursor += n))

  let narrative = 0
  const nextNarrative = () => DEMO_NARRATIVES[narrative++ % DEMO_NARRATIVES.length]

  for (const enc of take(wantSigned)) {
    if (await signOne(db, repos, enc, nextNarrative(), ctx)) counts.signed++
  }

  for (const enc of take(wantCosigned)) {
    const final = await signOne(db, repos, enc, nextNarrative(), ctx)
    if (!final || !plan.cosigner) continue
    await coSignReport(db, repos, final.id, plan.cosigner)
    counts.cosigned++
  }

  for (const enc of take(wantAmended)) {
    const final = await signOne(db, repos, enc, nextNarrative(), ctx)
    if (!final) continue
    const amended = await amendReport(db, repos, final.id, ctx)
    await updateReportDraft(
      db,
      repos,
      amended.id,
      { narrative: `${amended.narrative}\n\nAddendum démo : précision clinique ajoutée.` },
      ctx,
    )
    await finalizeReport(db, repos, amended.id, { contentSnapshot: final.contentSnapshot }, ctx)
    counts.amended++
  }

  return counts
}
