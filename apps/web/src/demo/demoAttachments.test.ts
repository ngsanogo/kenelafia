/**
 * This suite writes SEALED, under a session DEK.
 *
 * `status` and the file NAME are sealed fields: filtering or reading them from raw rows matches or
 * shows nothing. `seedDemoAttachments`, `seedDemoReports`, `listPatientAttachments` and
 * `listEncounterAttachments` must hydrate first, then filter or display.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { listEncounterAttachments, listPatientAttachments } from '@/repo/attachments'
import { seedDemoAttachments } from './demoAttachments'
import { ReadGuard } from '@/auth/readGuard'

/** Bare Dexie, no guard middleware: state the read intent rather than omit the (now required) guard. */
function openGuard(): ReadGuard {
  const g = new ReadGuard()
  g.set({ kind: 'open', reason: 'unit test on a bare Dexie: no read guard is installed' })
  return g
}

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

beforeEach(async () => {
  db = openDb(`test-demo-attachments-${counter++}`)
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

describe('seedDemoAttachments', () => {
  it('attaches demo documents to finished encounters only', async () => {
    const p = await repos.patients.create(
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
    const finished = await repos.encounters.create(
      {
        patientId: p.id,
        type: { coding: [], text: 'Consultation générale' },
        status: 'finished',
        periodStart: nowIso(),
      },
      ctx,
    )
    await repos.encounters.create(
      {
        patientId: p.id,
        type: { coding: [], text: 'Consultation en cours' },
        status: 'in-progress',
        periodStart: nowIso(),
      },
      ctx,
    )

    const n = await seedDemoAttachments(db, repos, ctx)
    expect(n).toBe(1)

    const patientDocs = await listPatientAttachments(db, repos, p.id, openGuard())
    expect(patientDocs).toHaveLength(1)
    expect(patientDocs[0].encounterId).toBe(finished.id)
    expect(patientDocs[0].sha256).toMatch(/^[a-f0-9]{64}$/)

    const encDocs = await listEncounterAttachments(db, repos, finished.id, openGuard())
    expect(encDocs).toHaveLength(1)

    const blob = await db.attachmentBlobs.get(patientDocs[0].id)
    expect(blob).toBeDefined()
    expect(blob?.enc != null || (blob?.bytes?.byteLength ?? 0) > 0).toBe(true)
  })

  it('does nothing when there is no finished consultation', async () => {
    expect(await seedDemoAttachments(db, repos, ctx)).toBe(0)
  })
})
