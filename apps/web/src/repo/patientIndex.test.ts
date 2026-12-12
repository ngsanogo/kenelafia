import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { buildPatientIndex, loadActivePatients, PatientIndex, SEARCH_LIMIT } from './patientIndex'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import type { Draft } from './repository'
import type { Patient } from '@kenelafia/domain/entities'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { normalizeName } from '@/core/phonetics'

/** Pins `PatientIndex` behaviour, using records built through the real repositories. */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let dbName: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

function draft(family: string, given: string[], over: Partial<Patient> = {}): Draft<Patient, never> {
  return {
    family,
    given,
    gender: 'female',
    birthDate: '1994-05-02',
    birthDatePrecision: 'day',
    birthDateEstimated: false,
    ...over,
  } as Draft<Patient, never>
}

/** The derived fields the index reads, as the repository writes them. */
function namesOf(d: Pick<Patient, 'family' | 'given'>): Partial<Patient> {
  return {
    familyNormalized: normalizeName(d.family),
    givenNormalized: normalizeName(d.given.join(' ')),
  }
}

beforeEach(async () => {
  dbName = `test-patientindex-${dbCounter++}`
  db = openDb(dbName)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seedSite()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('PatientIndex — incremental maintenance', () => {
  it('apply() makes a new record searchable immediately (no rebuild)', async () => {
    const index = new PatientIndex()
    index.replaceAll([]) // opens the index — otherwise apply() is a no-op
    expect(index.size).toBe(0)
    const p = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    index.apply(p)
    expect(index.size).toBe(1)
    expect(index.search('traor').patients.map((r) => r.id)).toContain(p.id)
    expect(index.findDuplicates({ family: 'Traore', given: ['Awa'] }).length).toBeGreaterThanOrEqual(1)
  })

  it('apply() on a RENAME refreshes the derived fields (old name gone, new one searchable)', async () => {
    const index = new PatientIndex()
    index.replaceAll([])
    const p = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    index.apply(p)
    expect(index.search('traor').patients.map((r) => r.id)).toContain(p.id)
    // apply(saved) must replace the entry, not merge into it, so the old name stops matching.
    const renamed = await repos.patients.update(p.id, { family: 'Koné' }, ctx)
    index.apply(renamed)
    expect(index.search('traor').patients).toHaveLength(0)
    expect(index.search('kone').patients.map((r) => r.id)).toContain(p.id)
    expect(index.findDuplicates({ family: 'Traore', given: ['Awa'] })).toHaveLength(0)
    expect(index.findDuplicates({ family: 'Kone', given: ['Awa'] }).length).toBeGreaterThanOrEqual(1)
    expect(index.size).toBe(1)
  })

  it('apply() is a NO-OP after clear() (no plaintext survives the session)', async () => {
    const index = await buildPatientIndex(db, kp)
    const late = await repos.patients.create(draft('Diallo', ['Aminata']), ctx)
    index.clear() // sign-out: index closed and purged
    expect(index.isOpen).toBe(false)
    // An in-flight write resolving after sign-out must not re-insert plaintext.
    index.apply(late)
    expect(index.size).toBe(0)
    expect(index.search('diallo').patients).toHaveLength(0)
  })

  it('apply() of a tombstone (del=1) removes the record from the index', async () => {
    const index = await buildPatientIndex(db, kp)
    const p = await repos.patients.create(draft('Diallo', ['Aminata']), ctx)
    index.apply(p)
    expect(index.search('diallo').patients).toHaveLength(1)
    const deleted = await repos.patients.softDelete(p.id, 'doublon', ctx)
    index.apply(deleted)
    expect(index.search('diallo').patients).toHaveLength(0)
    expect(index.size).toBe(0)
  })

  it('apply(tombstone) and clear() purge the index', async () => {
    const a = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const b = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    const index = await buildPatientIndex(db, kp)
    expect(index.size).toBe(2)
    const gone = await repos.patients.softDelete(a.id, 'test', ctx)
    index.apply(gone)
    expect(index.size).toBe(1)
    expect(index.search('traor').patients).toHaveLength(0)
    expect(index.search('kone').patients.map((r) => r.id)).toContain(b.id)
    index.clear()
    expect(index.size).toBe(0)
    expect(index.isOpen).toBe(false)
  })

  it('replaceAll() ignores deleted records', async () => {
    const active = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const gone = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    await repos.patients.softDelete(gone.id, 'test', ctx)
    const { patients } = await loadActivePatients(db, kp)
    expect(patients.map((p) => p.id)).toEqual([active.id])
    const index = new PatientIndex()
    index.replaceAll(patients)
    expect(index.size).toBe(1)
  })

  it('search() past the limit returns the MOST RECENT records (sort BEFORE truncation — F1)', async () => {
    // 60 namesakes overflow the limit (50); the limit must apply after sorting by recency so the
    // most recently updated record is always present.
    const patients: Patient[] = []
    for (let i = 0; i < 60; i++) {
      const p = await repos.patients.create(draft('Traoré', [`P${i}`]), ctx)
      // Increasing timestamps, deterministic: P59 is the most recent, P0 the oldest.
      patients.push({ ...p, updatedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z` })
    }
    const index = new PatientIndex()
    index.replaceAll(patients)
    const res = index.search('traor').patients
    expect(res).toHaveLength(50)
    expect(res[0].given).toEqual(['P59']) // the most recent comes first
    expect(res.some((r) => r.given[0] === 'P0')).toBe(false) // the oldest falls outside the top-50
  })

  it('finds one person by given name and surname among many who share one or the other', async () => {
    // Sixty people share the surname and sixty the given name, all updated after the one looked for.
    const wanted = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const patients: Patient[] = [{ ...wanted, updatedAt: '2026-01-01T00:00:00.000Z' }]
    for (let i = 0; i < 60; i++) {
      const stamp = `2026-02-01T00:00:${String(i).padStart(2, '0')}.000Z`
      const base = i % 2 ? draft('Traoré', ['Moussa']) : draft('Koné', ['Awa'])
      patients.push({ ...wanted, ...base, id: `other-${i}`, updatedAt: stamp, ...namesOf(base) })
    }
    const index = new PatientIndex()
    index.replaceAll(patients)

    expect(index.search('Awa Traoré')).toEqual({ patients: [patients[0]], closest: false, more: false })
    expect(index.search('Traoré Awa', 8).patients.map((p) => p.id)).toEqual([wanted.id])
  })

  it('says when nobody has every word, and gives the records that come nearest', async () => {
    const awa = await repos.patients.create(draft('Coulibaly', ['Awa']), ctx)
    const hawa = await repos.patients.create(draft('Coulibaly', ['Hawa']), ctx)
    const oumar = await repos.patients.create(draft('Coulibaly', ['Oumar']), ctx)
    const index = new PatientIndex()
    index.replaceAll([awa, hawa, oumar])

    // Misspelled: both women come as near in spelling, the one whose given name is as typed first.
    const found = index.search('Awa Koulibaly')
    expect(found.closest).toBe(true)
    expect(found.patients.map((p) => p.id)).toEqual([awa.id, hawa.id])
    // The wrong year does not hide the person.
    expect(index.search('Oumar Coulibaly 1950')).toMatchObject({ closest: true, patients: [oumar] })
    expect(index.search('Xyz')).toEqual({ patients: [], closest: false, more: false })
  })

  it('says when others answer past the limit', async () => {
    const one = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const two = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const index = new PatientIndex()
    index.replaceAll([one, two])

    expect(index.search('Awa Traoré', 1)).toMatchObject({ more: true })
    expect(index.search('Awa Traoré', 1).patients).toHaveLength(1)
    expect(index.search('Awa Traoré', 2)).toMatchObject({ more: false })
    expect(index.search('', 1)).toMatchObject({ more: true, closest: false })
  })

  it('listRecent() sorts from most recent to oldest', async () => {
    const a = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const b = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    // Explicit timestamps: deterministic, no dependency on wall-clock resolution.
    const older = { ...a, updatedAt: '2026-01-01T00:00:00.000Z' }
    const newer = { ...b, updatedAt: '2026-06-01T00:00:00.000Z' }
    const index = new PatientIndex()
    index.replaceAll([older, newer])
    const recent = index.listRecent()
    expect(recent[0].id).toBe(newer.id)
    expect(recent[1].id).toBe(older.id)
  })

  it('listRecent() never returns more than its limit (bounds the default patient list — #297)', async () => {
    const patients: Patient[] = []
    for (let i = 0; i < 60; i++) {
      const p = await repos.patients.create(draft('Koné', [`P${i}`]), ctx)
      patients.push({ ...p, updatedAt: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z` })
    }
    const index = new PatientIndex()
    index.replaceAll(patients)
    expect(index.listRecent()).toHaveLength(SEARCH_LIMIT) // default ceiling
    expect(index.listRecent(10)).toHaveLength(10) // explicit smaller ceiling honoured
    expect(index.listRecent()[0].given).toEqual(['P59']) // most recent kept, oldest truncated
  })
})

describe('buildPatientIndex — decrypted rebuild', () => {
  it('rebuilds the index by DECRYPTING sealed records (encryption at rest)', async () => {
    const p = await repos.patients.create(draft('Traoré', ['Awa'], { phone: '06 11 22 33' }), ctx)
    // The stored row carries the sealed envelope; the index reopens it under the DEK.
    expect((await db.patients.get(p.id))?.enc).toBeDefined()
    const index = await buildPatientIndex(db, kp)
    expect(index.search('traoré').patients.map((r) => r.id)).toContain(p.id)
    const dups = index.findDuplicates({ family: 'Traoré', given: ['Awa'], phone: '+223 06 11 22 33' })
    expect(dups.some((d) => d.patient.id === p.id)).toBe(true)
  })

  it('an unreadable sealed row is reported, never fatal (F7 resilience)', async () => {
    const corrupt = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const intact = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    // Graft another record's envelope onto this row: its AAD names the other id, so it no longer
    // opens — the same failure as a damaged envelope.
    const graft = (await db.patients.get(intact.id))?.enc
    await db.patients.update(corrupt.id, { enc: graft })
    // The unreadable row is REPORTED, not fatal; the others load, so the app stays usable.
    const { patients, unreadableIds } = await loadActivePatients(db, kp)
    expect(unreadableIds).toEqual([corrupt.id])
    expect(patients.map((r) => r.id)).toEqual([intact.id])
  })
})

describe('PatientIndex — forgiving search (step 0.5)', () => {
  async function seedTrio() {
    const awa = await repos.patients.create(
      draft('Traoré', ['Awa'], { birthDate: '1990-07-22', phone: '+223 06 21 43 08' }),
      ctx,
    )
    const fatou = await repos.patients.create(
      draft("N'Diaye", ['Fatou'], { birthDate: '1985-03-10', phone: '09 11 22 33' }),
      ctx,
    )
    const bakary = await repos.patients.create(
      draft('Koné', ['Bakary'], { birthDate: '2000-01-05', phone: '06 00 11 22' }),
      ctx,
    )
    const index = await buildPatientIndex(db, kp)
    return { index, awa, fatou, bakary }
  }

  it('finds by phone: full number, trailing digits, or +223 format with spaces', async () => {
    const { index, awa } = await seedTrio()
    expect(index.search('06214308').patients.map((r) => r.id)).toEqual([awa.id]) // full national number
    expect(index.search('214308').patients.map((r) => r.id)).toEqual([awa.id]) // trailing digits (substring)
    expect(index.search('+223 06 21 43 08').patients.map((r) => r.id)).toEqual([awa.id]) // the format used in the field
    expect(index.search('00000').patients).toHaveLength(0) // number that exists for nobody
  })

  it('finds by year of birth (exactly 4 digits)', async () => {
    const { index, awa, bakary } = await seedTrio()
    expect(index.search('1990').patients.map((r) => r.id)).toEqual([awa.id])
    expect(index.search('2000').patients.map((r) => r.id)).toEqual([bakary.id])
    expect(index.search('1900').patients).toHaveLength(0) // nobody was born that year
  })

  it('finds a surname carrying a particle: "Ndiaye" matches "N’Diaye"', async () => {
    const { index, fatou } = await seedTrio()
    expect(index.search('Ndiaye').patients.map((r) => r.id)).toEqual([fatou.id]) // without the apostrophe
    expect(index.search("N'Diaye").patients.map((r) => r.id)).toEqual([fatou.id]) // with the apostrophe
    expect(index.search('Fatou').patients.map((r) => r.id)).toEqual([fatou.id]) // given name
  })

  it('non-regression: the record number (IPP) and name-prefix search still work', async () => {
    const { index, awa, bakary } = await seedTrio()
    expect(index.search(awa.readableId).patients.map((r) => r.id)).toEqual([awa.id]) // exact IPP
    expect(index.search('CSK-').patients.map((r) => r.id)).toHaveLength(3) // site prefix
    expect(index.search('traor').patients.map((r) => r.id)).toEqual([awa.id]) // name prefix
    expect(index.search('kon').patients.map((r) => r.id)).toEqual([bakary.id])
  })
})

describe('PatientIndex — deceased patients', () => {
  it('are hidden from the active list but still found by an explicit search', async () => {
    const alive = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const dead = await repos.patients.create(draft('Koné', ['Bakary'], { deceasedBoolean: true }), ctx)
    const index = await buildPatientIndex(db, kp)

    // Home list (empty query) excludes the deceased patient…
    expect(index.listRecent().map((r) => r.id)).toEqual([alive.id])
    expect(index.search('').patients.map((r) => r.id)).toEqual([alive.id])
    // …but an explicit search still reaches the record (history, or to reverse the mark).
    expect(index.search('Koné').patients.map((r) => r.id)).toEqual([dead.id])
  })

  it('remain dedup candidates, so nobody re-registers a deceased person as new', async () => {
    await repos.patients.create(draft('Koné', ['Bakary'], { deceasedBoolean: true }), ctx)
    const index = await buildPatientIndex(db, kp)
    expect(index.findDuplicates({ family: 'Kone', given: ['Bakary'] }).length).toBeGreaterThanOrEqual(1)
  })
})

describe('PatientIndex — inactive patients (#83)', () => {
  it('are hidden from the active list but still found by an explicit search', async () => {
    const active = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const inactive = await repos.patients.create(draft('Koné', ['Bakary'], { active: false }), ctx)
    const index = await buildPatientIndex(db, kp)

    // Home list (empty query) excludes the inactive patient…
    expect(index.listRecent().map((r) => r.id)).toEqual([active.id])
    expect(index.search('').patients.map((r) => r.id)).toEqual([active.id])
    // …but an explicit search still reaches the record (history, or to reactivate).
    expect(index.search('Koné').patients.map((r) => r.id)).toEqual([inactive.id])
  })

  it('remain dedup candidates, so nobody re-registers a moved-away person as new', async () => {
    await repos.patients.create(draft('Koné', ['Bakary'], { active: false }), ctx)
    const index = await buildPatientIndex(db, kp)
    expect(index.findDuplicates({ family: 'Kone', given: ['Bakary'] }).length).toBeGreaterThanOrEqual(1)
  })

  it('an explicit active:true is treated as active (only === false is inactive)', async () => {
    const known = await repos.patients.create(draft('Diallo', ['Fanta'], { active: true }), ctx)
    const index = await buildPatientIndex(db, kp)
    expect(index.listRecent().map((r) => r.id)).toContain(known.id)
  })
})

describe('PatientIndex — remindersExcludedIds', () => {
  it('unions deceased and inactive patients, and no one else', async () => {
    const alive = await repos.patients.create(draft('Traoré', ['Awa']), ctx)
    const dead = await repos.patients.create(draft('Koné', ['Bakary'], { deceasedBoolean: true }), ctx)
    const gone = await repos.patients.create(draft('Diallo', ['Fanta'], { active: false }), ctx)
    const index = await buildPatientIndex(db, kp)

    const excluded = index.remindersExcludedIds()
    expect(excluded.has(dead.id)).toBe(true)
    expect(excluded.has(gone.id)).toBe(true)
    expect(excluded.has(alive.id)).toBe(false)
    expect(excluded.size).toBe(2)
  })
})

describe('PatientIndex — search by issued identifier', () => {
  /** FABRICATED digits, real NINA shape (14 + check letter). A fixture is committed forever. */
  const NINA = '12345678901234N'

  /** `other` carries no identifier at all. */
  async function seedPair() {
    const structured = await repos.patients.create(
      draft('Traoré', ['Awa'], {
        identifiers: [
          { system: 'nina', value: NINA },
          { system: 'insurance', value: 'AMO-77/2026' },
        ],
      }),
      ctx,
    )
    const other = await repos.patients.create(draft('Koné', ['Bakary']), ctx)
    const index = await buildPatientIndex(db, kp)
    return { index, structured, other }
  }

  it('finds a patient by a structured identifier, whatever separators were typed', async () => {
    const { index, structured } = await seedPair()
    expect(index.search(NINA).patients.map((r) => r.id)).toEqual([structured.id])
    expect(index.search('1234 5678 901234 N').patients.map((r) => r.id)).toEqual([structured.id])
    expect(index.search('1234-5678-901234-n').patients.map((r) => r.id)).toEqual([structured.id])
  })

  it('finds a patient by an identifier of any system, not just the NINA', async () => {
    const { index, structured } = await seedPair()
    expect(index.search('AMO-77/2026').patients.map((r) => r.id)).toEqual([structured.id])
    expect(index.search('amo772026').patients.map((r) => r.id)).toEqual([structured.id])
  })

  /**
   * An identifier is a key, matched whole. A desk that typed half a NINA must be told "not found"
   * rather than shown a stranger's record.
   */
  it('does not match on a fragment of an identifier', async () => {
    const { index } = await seedPair()
    expect(index.search(NINA.slice(0, 8)).patients).toHaveLength(0)
    expect(index.search(NINA.slice(6)).patients).toHaveLength(0)
  })

  it('an identifier nobody carries finds nobody', async () => {
    const { index } = await seedPair()
    expect(index.search('00000000000000X').patients).toHaveLength(0)
  })

  /**
   * Criterion order short-circuits the scan; it does not filter. A 4-digit query still reads as a
   * birth year, and a name still matches by prefix, with identifiers in the index.
   */
  it('leaves the other search criteria intact', async () => {
    const { index, structured, other } = await seedPair()
    expect(
      index
        .search('1994')
        .patients.map((r) => r.id)
        .sort(),
    ).toEqual([structured.id, other.id].sort())
    expect(index.search('traor').patients.map((r) => r.id)).toEqual([structured.id])
  })
})
