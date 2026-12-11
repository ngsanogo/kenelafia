import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { startEncounter, saveObservation } from './clinical'
import { loadPatientBundles } from './researchData'
import { exportableClinicalObservations, projectUncodedTermFacts } from '@/omop/clinicalFacts'
import {
  InvalidAssignedCodeError,
  UncodedTermStateError,
  dismissUncodedTerm,
  listWaitingUncodedTerms,
  mapUncodedTerm,
} from './uncodedTerms'

/**
 * A free-text diagnosis the signed pack cannot code is FILED into the coding queue instead of
 * being lost at export. These tests exercise the capture, its scope, the terminologist
 * transitions, and the sealed round-trip — all through the real `saveObservation` write path, never
 * a hand-built uncoded term.
 */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
let encounterId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seed() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
    ctx,
  )
  encounterId = enc.id
}

beforeEach(async () => {
  dbName = `test-uncoded-terms-${dbCounter++}`
  db = openDb(dbName)
  // Sealed repositories: `typedText`/`assignedCode` are sealed, so writing WITHOUT a DEK would
  // store them in the clear and the sealing oracle below would be meaningless.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
}, 30_000)

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

/** Saves a free-text diagnosis and returns its observation id. */
async function recordFreeTextDiagnosis(text: string, conceptCode = 'diagnostic-principal') {
  const obs = await saveObservation(
    db,
    repos,
    { encounterId, patientId, conceptCode, value: text, effectiveDateTime: '2026-04-01' },
    ctx,
  )
  return obs.id
}

describe('UncodedTerm capture — a term the pack cannot code is kept', () => {
  it('a free-text diagnosis files an uncoded term linked to its observation and encounter', async () => {
    const obsId = await recordFreeTextDiagnosis('Paludisme grave avec anémie sévère')
    const queue = await listWaitingUncodedTerms(db, repos)
    expect(queue).toHaveLength(1)
    const term = queue[0]
    expect(term.state).toBe('proposed')
    expect(term.obsId).toBe(obsId)
    expect(term.encounterId).toBe(encounterId)
    expect(term.patientId).toBe(patientId)
    expect(term.conceptCode).toBe('diagnostic-principal')
    // The clinician's free text is preserved for the terminologist — NOT thrown away.
    expect(term.typedText).toBe('Paludisme grave avec anémie sévère')
    // And it carries the source event date, so the export is self-contained.
    expect(term.effectiveDateTime).toBe('2026-04-01')
  })

  it('captures ONLY narrative-diagnosis concepts, not every free-text field', async () => {
    // `motif-consultation` is `valueType: 'string'` but NOT a narrative diagnosis — an intentional
    // chief-complaint narrative, not an uncoded term. It must not enter the coding queue.
    await recordFreeTextDiagnosis('Fièvre depuis 3 jours', 'motif-consultation')
    // `poids` is numeric — never a term.
    await saveObservation(
      db,
      repos,
      { encounterId, patientId, conceptCode: 'poids', value: 60, effectiveDateTime: '2026-04-01' },
      ctx,
    )
    expect(await listWaitingUncodedTerms(db, repos)).toHaveLength(0)
  })

  it('is idempotent per observation — a re-save does not stack duplicates', async () => {
    await recordFreeTextDiagnosis('Drépanocytose homozygote')
    await recordFreeTextDiagnosis('Drépanocytose homozygote') // identical → saveObservation no-ops
    expect(await listWaitingUncodedTerms(db, repos)).toHaveLength(1)
  })

  it('does not capture an empty diagnosis', async () => {
    await recordFreeTextDiagnosis('   ')
    expect(await listWaitingUncodedTerms(db, repos)).toHaveLength(0)
  })

  it('seals the free text: the raw Dexie row exposes only the clear skeleton', async () => {
    const obsId = await recordFreeTextDiagnosis('Céphalées fébriles inhabituelles')
    const term = (await listWaitingUncodedTerms(db, repos))[0]
    const raw = await db.uncodedTerms.get(term.id)
    expect(raw).toBeDefined()
    // Sealed clinical content is inside `enc`, never beside it.
    expect(raw?.enc).toBeDefined()
    expect(raw?.typedText).toBeUndefined()
    expect(raw?.conceptCode).toBeUndefined()
    // Clear skeleton stays queryable without a key.
    expect(raw?.state).toBe('proposed')
    expect(raw?.obsId).toBe(obsId)
    expect(raw?.patientId).toBe(patientId)
  })
})

describe('UncodedTerm lifecycle — terminologist transitions', () => {
  it('maps an uncoded term to a controlled code (proposed → mapped)', async () => {
    await recordFreeTextDiagnosis('Paludisme grave')
    const term = (await listWaitingUncodedTerms(db, repos))[0]
    const mapped = await mapUncodedTerm(
      db,
      repos,
      term.id,
      { assignedCode: 'PALUDISME-GROSSESSE', retainedLabel: 'Paludisme au cours de la grossesse' },
      ctx,
    )
    expect(mapped.state).toBe('mapped')
    expect(mapped.assignedCode).toBe('PALUDISME-GROSSESSE')
    expect(mapped.retainedLabel).toBe('Paludisme au cours de la grossesse')
    // Once mapped, it leaves the queue.
    expect(await listWaitingUncodedTerms(db, repos)).toHaveLength(0)
  })

  it('dismisses an uncoded term (proposed → rejected), keeping it out of the queue', async () => {
    await recordFreeTextDiagnosis('à revoir')
    const term = (await listWaitingUncodedTerms(db, repos))[0]
    const rejected = await dismissUncodedTerm(db, repos, term.id, 'Not a diagnosis', ctx)
    expect(rejected.state).toBe('rejected')
    expect(rejected.rejectionReason).toBe('Not a diagnosis')
    expect(await listWaitingUncodedTerms(db, repos)).toHaveLength(0)
  })

  it('refuses a second transition — a resolved term is terminal', async () => {
    await recordFreeTextDiagnosis('Paludisme grave')
    const term = (await listWaitingUncodedTerms(db, repos))[0]
    await mapUncodedTerm(db, repos, term.id, { assignedCode: 'PALUDISME-GROSSESSE' }, ctx)
    await expect(dismissUncodedTerm(db, repos, term.id, undefined, ctx)).rejects.toBeInstanceOf(
      UncodedTermStateError,
    )
    await expect(
      mapUncodedTerm(db, repos, term.id, { assignedCode: 'GROSSESSE-NORMALE' }, ctx),
    ).rejects.toBeInstanceOf(UncodedTermStateError)
  })

  it('refuses free text in the assigned code — the export-safety boundary', async () => {
    await recordFreeTextDiagnosis('Paludisme grave')
    const term = (await listWaitingUncodedTerms(db, repos))[0]
    await expect(
      mapUncodedTerm(db, repos, term.id, { assignedCode: 'un paludisme grave' }, ctx),
    ).rejects.toBeInstanceOf(InvalidAssignedCodeError)
    // The term stays proposed — a refused mapping changes nothing.
    expect(await listWaitingUncodedTerms(db, repos)).toHaveLength(1)
  })

  /**
   * End-to-end through the real Dexie store: once mapped, a term the export would otherwise drop
   * rides the research bundle and projects to an OMOP fact on its assigned code — the whole point
   * of the queue.
   */
  it('a mapped term reaches the research bundle and projects to an OMOP fact', async () => {
    const obsId = await recordFreeTextDiagnosis('Paludisme grave')
    const term = (await listWaitingUncodedTerms(db, repos))[0]
    await mapUncodedTerm(db, repos, term.id, { assignedCode: 'PALUDISME-GROSSESSE' }, ctx)

    const bundles = await loadPatientBundles(db, repos)
    const bundle = bundles.find((b) => b.patient.id === patientId)
    expect(bundle).toBeDefined()
    expect(bundle!.uncodedTerms.map((t) => t.id)).toContain(term.id)

    const facts = projectUncodedTermFacts(
      bundle!.uncodedTerms,
      new Set(exportableClinicalObservations(bundle!.observations).map((o) => o.id)),
    )
    const fact = facts.find((f) => f.sourceId === `uncoded-term:${term.id}`)
    expect(fact).toBeDefined()
    expect(fact!.conceptCode).toBe('PALUDISME-GROSSESSE')
    // The source observation is the one the free text was written under.
    expect(exportableClinicalObservations(bundle!.observations).map((o) => o.id)).toContain(obsId)
    // No free text leaks into the fact.
    expect(JSON.stringify(fact)).not.toContain('Paludisme grave')
  })
})
