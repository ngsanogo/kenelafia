/**
 * This suite writes SEALED, under a session DEK.
 *
 * `status` is a sealed field: filtering encounters on it over raw rows matches nothing.
 * `seedDemoReports` must hydrate first, then filter.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { verifyReportIntegrity } from '@/reports/clinicalReport'
import { seedDemoReports } from './demoReports'
import { listFinalReports } from '@/repo/reports'
import type { Patient } from '@kenelafia/domain/entities'

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

beforeEach(async () => {
  db = openDb(`test-demo-reports-${counter++}`)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
})
afterEach(async () => {
  await db.delete()
})

async function makePatient(): Promise<Patient> {
  return repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
}

/** `count` finished consultations, spaced so the ordering is deterministic. */
async function makeFinished(patient: Patient, count: number): Promise<string[]> {
  const ids: string[] = []
  for (let i = 0; i < count; i++) {
    const enc = await repos.encounters.create(
      {
        patientId: patient.id,
        type: { coding: [], text: `Consultation ${i}` },
        status: 'finished',
        periodStart: `2026-0${i + 1}-01T09:00:00.000Z`,
      },
      ctx,
    )
    ids.push(enc.id)
  }
  return ids
}

describe('seedDemoReports', () => {
  it('attaches a signed report to finished consultations only', async () => {
    const p = await makePatient()
    const [finished] = await makeFinished(p, 1)
    // An in-progress encounter must NOT receive a report.
    await repos.encounters.create(
      {
        patientId: p.id,
        type: { coding: [], text: 'Consultation en cours' },
        status: 'in-progress',
        periodStart: nowIso(),
      },
      ctx,
    )

    const counts = await seedDemoReports(db, repos, ctx, { signed: 5 })
    expect(counts).toEqual({ signed: 1, cosigned: 0, amended: 0, skipped: [] })

    const reports = await listFinalReports(db, repos)
    expect(reports).toHaveLength(1)
    expect(reports[0].encounterId).toBe(finished)
    expect(reports[0].status).toBe('final')
    expect(reports[0].signature).toBeTruthy()
    expect(await verifyReportIntegrity(reports[0])).toBe(true)
  })

  it('does nothing when there is no finished consultation', async () => {
    expect(await seedDemoReports(db, repos, ctx, { signed: 5 })).toEqual({
      signed: 0,
      cosigned: 0,
      amended: 0,
      skipped: [],
    })
  })

  /**
   * THE oracle for the double-report defect: two seeders each took "the N most recent finished
   * consultations" with no exclusion, so six consultations carried two unrelated signed reports.
   * `createReportDraft` has no duplicate guard and the UI does not flag a second report, so nothing
   * would have surfaced it. Slices must be DISJOINT.
   *
   * Sabotage that proves the oracle: reset `cursor` to 0 between slices in `seedDemoReports` and the
   * `Set` size drops below the report count here.
   */
  it('never puts two reports on the same consultation, across every slice', async () => {
    const p = await makePatient()
    await makeFinished(p, 9)
    const cosigner = { ...ctx, userId: 'user-2', role: 'Physician' as const }

    const counts = await seedDemoReports(db, repos, ctx, {
      signed: 3,
      cosigned: 3,
      amended: 3,
      cosigner,
    })
    expect(counts.signed).toBe(3)
    expect(counts.cosigned).toBe(3)
    expect(counts.amended).toBe(3)
    expect(counts.skipped).toEqual([])

    // Each consultation receives exactly ONE original report. An amendment is a second final report
    // that `supersedes` the first (a correction history), so it is counted separately —
    // what must never happen is two UNRELATED originals on one consultation.
    const reports = await listFinalReports(db, repos)
    const originals = reports.filter((r) => !r.supersedes)
    const amendments = reports.filter((r) => r.supersedes)
    expect(amendments).toHaveLength(3)
    expect(originals).toHaveLength(9)
    expect(new Set(originals.map((r) => r.encounterId)).size).toBe(9)
  })

  it('exercises the co-signature and amendment paths', async () => {
    const p = await makePatient()
    await makeFinished(p, 2)
    const cosigner = { ...ctx, userId: 'user-2', role: 'Physician' as const }

    await seedDemoReports(db, repos, ctx, { cosigned: 1, amended: 1, cosigner })

    const reports = await listFinalReports(db, repos)
    expect(reports.some((r) => r.coSignature?.signatoryId === 'user-2')).toBe(true)
    expect(reports.some((r) => r.supersedes && r.narrative.includes('Addendum démo'))).toBe(true)
  })

  /**
   * A missing second signatory must be REPORTED, not silently dropped: the previous version minted a
   * passwordless `User` through the repository instead (`ENTITY_WRITE_PERMISSION.User` is null, so
   * nothing refused it) and replicated a login-less account to every workstation.
   */
  it('skips — visibly — when no valid second signatory is available', async () => {
    const p = await makePatient()
    await makeFinished(p, 2)

    const noPeer = await seedDemoReports(db, repos, ctx, { cosigned: 2 })
    expect(noPeer.cosigned).toBe(0)
    expect(noPeer.skipped).toEqual(['cosigned:2 (no second signatory available)'])

    const self = await seedDemoReports(db, repos, ctx, { cosigned: 2, cosigner: ctx })
    expect(self.skipped).toEqual(['cosigned:2 (co-signer is the author)'])

    const unprivileged = await seedDemoReports(db, repos, ctx, {
      cosigned: 2,
      cosigner: { ...ctx, userId: 'clerk-1', role: 'Cashier' },
    })
    expect(unprivileged.skipped).toEqual(['cosigned:2 (co-signer lacks report:cosign)'])

    // No user was created behind our back.
    expect(await repos.users.listActive()).toHaveLength(0)
  })

  /**
   * A reload soft-deletes the previous cohort's PATIENTS and leaves their encounters active. Without
   * the cohort filter, every slice lands on an orphan whose `patients.get` returns nothing and the
   * whole surface silently produces zero reports on the second load.
   */
  it('ignores consultations outside the requested cohort', async () => {
    const kept = await makePatient()
    const orphan = await makePatient()
    await makeFinished(orphan, 3)
    const keptEncounters = await makeFinished(kept, 2)

    const counts = await seedDemoReports(db, repos, ctx, {
      patientIds: new Set([kept.id]),
      signed: 5,
    })
    expect(counts.signed).toBe(2)
    const reports = await listFinalReports(db, repos)
    expect(reports.map((r) => r.encounterId).sort()).toEqual([...keptEncounters].sort())
  })
})
