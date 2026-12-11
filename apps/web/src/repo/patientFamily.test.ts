import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { buildPatientIndex } from './patientIndex'
import { mergePatients } from './patients'
import { listChildren, resolveMother, setMotherLink, clearMotherLink } from './patientFamily'
import { MotherLinkError } from '@kenelafia/domain/errors'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import type { Draft } from './repository'
import type { Patient } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'

/**
 * Mother ↔ child links, on sealed repositories (no key means nothing is encrypted and the test
 * proves nothing). Load-bearing case: merge preserves family links in both directions, since
 * `mergePatients` never repoints a reference.
 */

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let dbName: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin', // holds patient:merge
}

function draft(family: string, given: string[], over: Partial<Patient> = {}): Draft<Patient, never> {
  return {
    family,
    given,
    gender: 'female',
    birthDate: '1990-01-01',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    ...over,
  } as Draft<Patient, never>
}

beforeEach(async () => {
  dbName = `test-family-${counter++}`
  db = openDb(dbName)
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
  db.close()
  await Dexie.delete(dbName)
})

describe('resolveMother', () => {
  it('returns the mother when linked', async () => {
    const mother = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const child = await repos.patients.create(
      draft('Traoré', ['Bébé'], { motherId: mother.id, birthDate: '2026-02-01' }),
      ctx,
    )
    const resolved = await resolveMother(repos, child)
    expect(resolved?.id).toBe(mother.id)
  })

  it('returns undefined when there is no link, or the link is blank', async () => {
    const p = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    expect(await resolveMother(repos, p)).toBeUndefined()
    expect(await resolveMother(repos, { id: 'x', motherId: '   ' })).toBeUndefined()
  })

  it('never resolves a record as its own mother', async () => {
    const p = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    // Read defence: even a corrupt self-link must not resolve, though writes also refuse it.
    expect(await resolveMother(repos, { id: p.id, motherId: p.id })).toBeUndefined()
  })

  it('refuses a raw patients.update that sets an impossible mother', async () => {
    const elder = await repos.patients.create(
      draft('Koné', ['Ancien'], { gender: 'male', birthDate: '1926-01-01' }),
      ctx,
    )
    const boy = await repos.patients.create(
      draft('Koné', ['Petit'], { gender: 'male', birthDate: '2019-01-01' }),
      ctx,
    )
    await expect(repos.patients.update(elder.id, { motherId: boy.id }, ctx)).rejects.toMatchObject({
      reason: 'gender-male',
    })
  })

  /** Acceptance criterion: a merge that absorbs the mother must not break the child → mother link. */
  it('follows a merge: a link to the absorbed record reaches the surviving mother', async () => {
    const duplicateMother = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const child = await repos.patients.create(
      draft('Traoré', ['Bébé'], { motherId: duplicateMother.id, birthDate: '2026-02-01' }),
      ctx,
    )
    const survivor = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    // Absorb the linked mother into the survivor; the child's motherId is not repointed.
    await mergePatients(db, repos, survivor.id, duplicateMother.id, ctx)

    const resolved = await resolveMother(repos, (await repos.patients.get(child.id))!)
    expect(resolved?.id).toBe(survivor.id)
  })
})

describe('listChildren', () => {
  it('lists the children of a mother, most recent birth first, and keeps a deceased child', async () => {
    const mother = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const older = await repos.patients.create(
      draft('Traoré', ['Aîné'], { motherId: mother.id, birthDate: '2018-01-01' }),
      ctx,
    )
    const younger = await repos.patients.create(
      draft('Traoré', ['Cadet'], { motherId: mother.id, birthDate: '2024-01-01' }),
      ctx,
    )
    const lost = await repos.patients.create(
      draft('Traoré', ['Perdu'], {
        motherId: mother.id,
        birthDate: '2020-01-01',
        deceasedBoolean: true,
      }),
      ctx,
    )
    await repos.patients.create(draft('Koné', ['Étranger']), ctx) // not a child

    const index = await buildPatientIndex(db, kp)
    const children = await listChildren(db, index, mother.id)
    expect(children.map((c) => c.id)).toEqual([younger.id, lost.id, older.id])
  })

  it('finds no children for a childless patient', async () => {
    const mother = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const index = await buildPatientIndex(db, kp)
    expect(await listChildren(db, index, mother.id)).toEqual([])
  })

  /** The reverse direction of the acceptance criterion: children of an absorbed mother stay hers. */
  it('follows a merge: children pointing at the absorbed record still list under the survivor', async () => {
    const duplicateMother = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const child = await repos.patients.create(
      draft('Traoré', ['Bébé'], { motherId: duplicateMother.id, birthDate: '2026-02-01' }),
      ctx,
    )
    const survivor = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    await mergePatients(db, repos, survivor.id, duplicateMother.id, ctx)

    const index = await buildPatientIndex(db, kp)
    // The child still points at the absorbed id, but lists under the survivor.
    const children = await listChildren(db, index, survivor.id)
    expect(children.map((c) => c.id)).toEqual([child.id])
  })
})

describe('setMotherLink', () => {
  it('links a plausible mother and clears via clearMotherLink', async () => {
    const mother = await repos.patients.create(
      draft('Traoré', ['Awa'], { birthDate: '1990-01-01' }),
      ctx,
    )
    const child = await repos.patients.create(
      draft('Traoré', ['Bébé'], { gender: 'male', birthDate: '2020-01-01' }),
      ctx,
    )
    const linked = await setMotherLink(repos, child.id, mother.id, ctx)
    expect(linked.motherId).toBe(mother.id)
    expect((await resolveMother(repos, linked))?.id).toBe(mother.id)

    const cleared = await clearMotherLink(repos, child.id, ctx)
    expect(cleared.motherId).toBe('')
    expect(await resolveMother(repos, cleared)).toBeUndefined()
  })

  it('refuses the impossible case: a boy as mother of an older patient', async () => {
    const elder = await repos.patients.create(
      draft('Koné', ['Ancien'], { gender: 'male', birthDate: '1926-01-01' }),
      ctx,
    )
    const boy = await repos.patients.create(
      draft('Koné', ['Petit'], { gender: 'male', birthDate: '2019-01-01' }),
      ctx,
    )
    await expect(setMotherLink(repos, elder.id, boy.id, ctx)).rejects.toBeInstanceOf(MotherLinkError)
    await expect(setMotherLink(repos, elder.id, boy.id, ctx)).rejects.toMatchObject({
      reason: 'gender-male',
    })
    const reread = await repos.patients.get(elder.id)
    expect(reread?.motherId).toBeUndefined()
  })

  it('refuses inverted birth order even when gender is female', async () => {
    const younger = await repos.patients.create(
      draft('Diallo', ['Jeune'], { gender: 'female', birthDate: '2010-01-01' }),
      ctx,
    )
    const older = await repos.patients.create(
      draft('Diallo', ['Aîné'], { gender: 'male', birthDate: '1990-01-01' }),
      ctx,
    )
    await expect(setMotherLink(repos, older.id, younger.id, ctx)).rejects.toMatchObject({
      reason: 'born-after-child',
    })
  })

  it('stores the surviving mother id when the pick is a merge tombstone', async () => {
    const duplicate = await repos.patients.create(
      draft('Traoré', ['Awa'], { birthDate: '1990-01-01' }),
      ctx,
    )
    const survivor = await repos.patients.create(
      draft('Traoré', ['Awa'], { birthDate: '1990-01-01' }),
      ctx,
    )
    const child = await repos.patients.create(
      draft('Traoré', ['Bébé'], { gender: 'male', birthDate: '2020-01-01' }),
      ctx,
    )
    await mergePatients(db, repos, survivor.id, duplicate.id, ctx)

    const linked = await setMotherLink(repos, child.id, duplicate.id, ctx)
    expect(linked.motherId).toBe(survivor.id)
  })
})
