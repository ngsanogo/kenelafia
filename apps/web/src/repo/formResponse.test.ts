import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { FormDefinition } from '@kenelafia/domain/forms'
import {
  answeredConcepts,
  enteredAnswers,
  evaluateForm,
  flattenFields,
  prefillConceptCodes,
} from '@/forms/engine'
import { derivationProvenance } from '@/clinical/derivation'
import { CPN_FORM } from '@/clinical/cpnForm'
import {
  encounterObservations,
  patientObservations,
  recordObservation,
  startEncounter,
} from './clinical'
import {
  FormVersionDriftError,
  ensureFormDefinitionSnapshot,
  findFormResponse,
  type OpenedVisit,
  saveFilledForm,
  saveFormDraft,
} from './formResponse'

/**
 * Pins that saving a form must not void an observation just because the current definition
 * dropped its field — reopening an old visit under a newer form must preserve, not delete, data
 * from a field that has since left the form.
 */

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

/** v1 asks for weight AND height. */
const FORM_V1: FormDefinition = {
  code: 'test-visit',
  version: '1.0.0',
  title: 'Test visit',
  items: [
    {
      linkId: 'sec',
      type: 'group',
      text: 'Measurements',
      items: [
        { linkId: 'poids', type: 'field', conceptCode: 'poids' },
        { linkId: 'taille', type: 'field', conceptCode: 'taille' },
      ],
    },
  ],
}

/** v2 dropped height. The v1 answer for it must NOT be a casualty of that decision. */
const FORM_V2: FormDefinition = {
  ...FORM_V1,
  version: '2.0.0',
  items: [
    {
      linkId: 'sec',
      type: 'group',
      text: 'Measurements',
      items: [{ linkId: 'poids', type: 'field', conceptCode: 'poids' }],
    },
  ],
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
}

beforeEach(async () => {
  dbName = `test-formresp-${dbCounter++}`
  db = openDb(dbName)
  // With a DEK: an unkeyed repository writes in the clear, and every sealed-field read below
  // would then pass for the wrong reason (see repo/sealedByDefault.test.ts).
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await seed()
})
afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

async function newEncounter() {
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'CPN1', typeLabel: '1re CPN', at: '2026-04-01' },
    ctx,
  )
  return enc
}

/** Fills `def` with `values` and saves it, exactly as the screen does. */
async function save(
  def: FormDefinition,
  encounterId: string,
  values: Record<string, unknown>,
  status: 'in-progress' | 'completed' = 'completed',
  opened?: OpenedVisit,
) {
  const state = evaluateForm(def, values, { today: '2026-04-01' })
  return saveFilledForm(
    db,
    repos,
    {
      formDef: def,
      patientId,
      encounterId,
      answers: enteredAnswers(def, state),
      answered: answeredConcepts(def, state),
      effectiveDateTime: '2026-04-01',
      derivationProvenance,
      status,
      opened,
    },
    ctx,
  )
}

async function valueOf(encounterId: string, conceptCode: string) {
  const obs = await encounterObservations(db, repos, encounterId)
  return obs.find((o) => o.conceptCode === conceptCode)?.value
}

/**
 * The form checks for a colleague's changes before it saves; a sync can still land in between. The
 * write itself must keep them.
 */
describe('a colleague’s change that lands just before the write', () => {
  /** The form opened on a weight of 60, and nothing else. */
  const opened: OpenedVisit = {
    concepts: { record: { poids: 60 }, shown: { poids: 60 } },
    answers: { record: { poids: 60 }, shown: { poids: 60 } },
  }

  it('is neither erased nor replaced by what the form showed', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 62, taille: 161 }, 'in-progress')
    const { response } = await save(FORM_V1, enc.id, { poids: 60 }, 'in-progress', opened)

    expect(await valueOf(enc.id, 'poids')).toBe(62)
    expect(await valueOf(enc.id, 'taille')).toBe(161)
    expect(response.answers).toEqual({ poids: 62, taille: 161 })
  })

  it('gives way to what the person changed themselves', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 62, taille: 161 }, 'in-progress')
    await save(FORM_V1, enc.id, { poids: 65 }, 'in-progress', opened)

    expect(await valueOf(enc.id, 'poids')).toBe(65)
    expect(await valueOf(enc.id, 'taille')).toBe(161)
  })
})

describe('saving a filled form', () => {
  it('a value whose field left the form SURVIVES a re-save under the newer version', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 60, taille: 161 })
    expect(await valueOf(enc.id, 'taille')).toBe(161)

    // The visit is reopened years later; the form no longer asks for height.
    const result = await save(FORM_V2, enc.id, { poids: 61 })

    expect(await valueOf(enc.id, 'poids')).toBe(61)
    expect(await valueOf(enc.id, 'taille')).toBe(161)
    expect(result.preserved.map((o) => o.conceptCode)).toEqual(['taille'])
  })

  it('a value the user BLANKED is still voided — the form asked, and got no answer', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 60, taille: 161 })

    await save(FORM_V1, enc.id, { poids: 60 })

    expect(await valueOf(enc.id, 'taille')).toBeUndefined()
  })

  it('a value hidden by enableWhen is voided, and NOT reported as preserved', async () => {
    const conditional: FormDefinition = {
      ...FORM_V1,
      items: [
        {
          linkId: 'sec',
          type: 'group',
          items: [
            { linkId: 'poids', type: 'field', conceptCode: 'poids' },
            {
              linkId: 'taille',
              type: 'field',
              conceptCode: 'taille',
              enableWhen: '$reponse.poids > 50',
            },
          ],
        },
      ],
    }
    const enc = await newEncounter()
    await save(conditional, enc.id, { poids: 60, taille: 161 })
    expect(await valueOf(enc.id, 'taille')).toBe(161)

    const result = await save(conditional, enc.id, { poids: 40, taille: 161 })

    expect(await valueOf(enc.id, 'taille')).toBeUndefined()
    expect(result.preserved).toEqual([])
  })

  it('leaves ANOTHER form’s facts alone, even for a concept it asks about itself', async () => {
    const enc = await newEncounter()
    // A height recorded by the vitals form, stamped as such.
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId,
        conceptCode: 'taille',
        value: 161,
        effectiveDateTime: '2026-04-01',
        sourceForm: { formCode: 'vitals', linkId: 'taille' },
      },
      ctx,
    )

    await save(FORM_V1, enc.id, { poids: 60 })

    expect(await valueOf(enc.id, 'taille')).toBe(161)
  })
})

describe('patient-scoped fields', () => {
  /** ABO group belongs to the woman; weight belongs to the visit. */
  const SCOPED: FormDefinition = {
    code: 'test-scope',
    version: '1.0.0',
    title: 'Scoped',
    items: [
      {
        linkId: 'sec',
        type: 'group',
        items: [
          { linkId: 'poids', type: 'field', conceptCode: 'poids' },
          { linkId: 'groupe-abo', type: 'field', conceptCode: 'groupe-abo', scope: 'patient' },
        ],
      },
    ],
  }

  it('records a patient attribute ONCE across four visits, not four times', async () => {
    for (let i = 1; i <= 4; i++) {
      const enc = await startEncounter(
        db,
        repos,
        { patientId, typeCode: 'CPN1', typeLabel: 'CPN', at: `2026-0${i}-01` },
        ctx,
      )
      // The screen reads the known value back into every later visit — that is prefill's job.
      await save(SCOPED, enc.id, { poids: 60 + i, 'groupe-abo': 'O' })
    }

    const abo = (await patientObservations(db, repos, patientId)).filter(
      (o) => o.conceptCode === 'groupe-abo',
    )
    expect(abo).toHaveLength(1)
    const poids = (await patientObservations(db, repos, patientId)).filter(
      (o) => o.conceptCode === 'poids',
    )
    expect(poids).toHaveLength(4)
  })

  it('reports what it declined to write, rather than silently writing less', async () => {
    const first = await newEncounter()
    await save(SCOPED, first.id, { poids: 60, 'groupe-abo': 'O' })
    const second = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN2', typeLabel: 'CPN', at: '2026-05-01' },
      ctx,
    )

    const result = await save(SCOPED, second.id, { poids: 61, 'groupe-abo': 'O' })

    expect(result.unchangedPatientFacts).toEqual(['groupe-abo'])
    expect(result.observations.map((o) => o.conceptCode)).toEqual(['poids'])
  })

  it('DOES write a patient attribute that changed — a correction is a real fact', async () => {
    const first = await newEncounter()
    await save(SCOPED, first.id, { poids: 60, 'groupe-abo': 'O' })
    const second = await startEncounter(
      db,
      repos,
      { patientId, typeCode: 'CPN2', typeLabel: 'CPN', at: '2026-05-01' },
      ctx,
    )

    const result = await save(SCOPED, second.id, { poids: 61, 'groupe-abo': 'A' })

    expect(result.unchangedPatientFacts).toEqual([])
    const abo = (await patientObservations(db, repos, patientId)).filter(
      (o) => o.conceptCode === 'groupe-abo',
    )
    // Both survive: the series is the audit trail of what was believed when.
    expect(abo.map((o) => o.value).sort()).toEqual(['A', 'O'])
  })

  it('writes the FIRST occurrence, and stays stable however often that visit is re-saved', async () => {
    // Pins that the lookup excludes the current encounter (see isUnchangedPatientFact).
    const enc = await newEncounter()
    await save(SCOPED, enc.id, { poids: 60, 'groupe-abo': 'O' })
    await save(SCOPED, enc.id, { poids: 60, 'groupe-abo': 'O' })
    const third = await save(SCOPED, enc.id, { poids: 60, 'groupe-abo': 'O' })

    expect(third.unchangedPatientFacts).toEqual([])
    expect(await valueOf(enc.id, 'groupe-abo')).toBe('O')
    const abo = (await patientObservations(db, repos, patientId)).filter(
      (o) => o.conceptCode === 'groupe-abo',
    )
    expect(abo).toHaveLength(1)
  })

  it('the real antenatal form marks ABO and rhesus as patient-scoped, and weight as not', () => {
    // Guards the annotation itself: the mechanism above is inert on a form that never declares it.
    const byLink = new Map(flattenFields(CPN_FORM).map((f) => [f.linkId, f]))
    expect(byLink.get('groupe-abo')?.scope).toBe('patient')
    expect(byLink.get('rhesus')?.scope).toBe('patient')
    expect(byLink.get('electrophorese-hb')?.scope).toBe('patient')
    expect(byLink.get('poids')?.scope).toBeUndefined()
  })

  it('a patient-scoped field is prefilled even without prefillFromPrevious', () => {
    // Otherwise it renders blank and the clinician retypes it — the duplicate comes straight back.
    expect(prefillConceptCodes(SCOPED)).toContain('groupe-abo')
    expect(prefillConceptCodes(CPN_FORM)).toContain('rhesus')
  })
})

describe('provenance', () => {
  it('stamps each fact with the form field that asked for it', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 60 })

    const obs = await encounterObservations(db, repos, enc.id)
    expect(obs.find((o) => o.conceptCode === 'poids')?.sourceForm).toEqual({
      formCode: 'test-visit',
      linkId: 'poids',
    })
  })

  it('carries the back-link through a correction — a second save must not orphan the fact', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 60 })
    await save(FORM_V1, enc.id, { poids: 62 })

    const obs = await encounterObservations(db, repos, enc.id)
    const poids = obs.find((o) => o.conceptCode === 'poids')
    expect(poids?.value).toBe(62)
    expect(poids?.sourceForm).toEqual({ formCode: 'test-visit', linkId: 'poids' })
  })
})

describe('the response itself', () => {
  it('is persisted, keyed by linkId, frozen at the version that was rendered', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 60, taille: 161 })

    const response = await findFormResponse(db, repos, enc.id, 'test-visit')
    expect(response).toBeDefined()
    expect(response?.formVersion).toBe('1.0.0')
    expect(response?.status).toBe('completed')
    expect(response?.answers).toEqual({ poids: 60, taille: 161 })
  })

  it('is UPDATED, not duplicated, when the same visit is saved again', async () => {
    const enc = await newEncounter()
    const first = await save(FORM_V1, enc.id, { poids: 60 }, 'in-progress')
    const second = await save(FORM_V1, enc.id, { poids: 62 }, 'completed')

    expect(second.response.id).toBe(first.response.id)
    expect(second.response.status).toBe('completed')
    const all = await db.formResponses.where('encounterId').equals(enc.id).toArray()
    expect(all).toHaveLength(1)
  })

  it('excludes DERIVED values — they live as stamped observations, not twice', async () => {
    const withDerived: FormDefinition = {
      ...FORM_V1,
      items: [
        {
          linkId: 'sec',
          type: 'group',
          items: [
            { linkId: 'poids', type: 'field', conceptCode: 'poids' },
            {
              linkId: 'taille',
              type: 'field',
              conceptCode: 'taille',
              calculatedExpression: '160 + 1',
            },
          ],
        },
      ],
    }
    const enc = await newEncounter()
    const result = await save(withDerived, enc.id, { poids: 60 })

    expect(result.response.answers).toEqual({ poids: 60 })
    const taille = (await encounterObservations(db, repos, enc.id)).find(
      (o) => o.conceptCode === 'taille',
    )
    expect(taille?.value).toBe(161)
    expect(taille?.derived).toBe(true)
    expect(taille?.derivedFrom?.rule).toBe('160 + 1')
  })
})

describe('the frozen definition', () => {
  it('is written once per version, and reused by later saves', async () => {
    const a = await newEncounter()
    await save(FORM_V1, a.id, { poids: 60 })
    const b = await newEncounter()
    await save(FORM_V1, b.id, { poids: 58 })

    const stored = await db.formDefinitions.toArray()
    expect(stored).toHaveLength(1)
    const def = await repos.formDefinitions.get(stored[0].id)
    expect(def?.definition).toEqual(FORM_V1)
  })

  it('keeps each version side by side', async () => {
    const a = await newEncounter()
    await save(FORM_V1, a.id, { poids: 60 })
    await save(FORM_V2, a.id, { poids: 60 })

    const stored = await db.formDefinitions.toArray()
    expect(stored.map((d) => d.formVersion).sort()).toEqual(['1.0.0', '2.0.0'])
  })

  it('REFUSES a version whose definition changed — and writes nothing', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 60 })

    // Same version string, different content: the version no longer identifies one definition.
    const forged: FormDefinition = { ...FORM_V2, version: '1.0.0' }
    await expect(save(forged, enc.id, { poids: 61 })).rejects.toThrow(FormVersionDriftError)

    // The refusal is total: the earlier response and its answers are untouched.
    expect(await valueOf(enc.id, 'poids')).toBe(60)
    const response = await findFormResponse(db, repos, enc.id, 'test-visit')
    expect(response?.answers).toEqual({ poids: 60 })
  })

  it('indexes (code, formVersion) for real — the pair is CLEAR, not sealed', async () => {
    // A sealed field indexes nothing, so `&[code+formVersion]` would silently match no row and
    // `ensureFormDefinitionSnapshot` would write a duplicate on every save; this asserts the index
    // is genuinely usable.
    const enc = await newEncounter()
    await ensureFormDefinitionSnapshot(db, repos, FORM_V1, ctx)

    const row = await db.formDefinitions
      .where('[code+formVersion]')
      .equals(['test-visit', '1.0.0'])
      .first()
    expect(row).toBeDefined()
    expect(row?.formVersion).toBe('1.0.0')

    await save(FORM_V1, enc.id, { poids: 60 })
    expect(await db.formDefinitions.count()).toBe(1)
  })
})

/**
 * A consultation being typed survives a power cut: the draft is the visit's in-progress response,
 * writes no observation, and never touches a closed visit.
 */
describe('the draft of a consultation being typed (CSL-03)', () => {
  async function draft(encounterId: string, answers: Record<string, unknown>) {
    const state = evaluateForm(FORM_V1, answers, { today: '2026-04-01' })
    return saveFormDraft(
      db,
      repos,
      { formDef: FORM_V1, patientId, encounterId, answers: enteredAnswers(FORM_V1, state) },
      ctx,
    )
  }

  it('keeps the answers as an in-progress response, and writes no observation', async () => {
    const enc = await newEncounter()
    await draft(enc.id, { poids: 61 })
    await draft(enc.id, { poids: 62, taille: 160 })
    const response = await findFormResponse(db, repos, enc.id, FORM_V1.code)
    expect(response?.status).toBe('in-progress')
    expect(response?.answers).toEqual({ poids: 62, taille: 160 })
    expect(await encounterObservations(db, repos, enc.id)).toEqual([])
  })

  it('writes nothing when the answers did not change since the last draft', async () => {
    const enc = await newEncounter()
    const first = await draft(enc.id, { poids: 61 })
    const again = await draft(enc.id, { poids: 61 })
    expect(again?.version).toBe(first?.version)
  })

  it('never touches a closed visit: its answers and its observations stay as the save left them', async () => {
    const enc = await newEncounter()
    await save(FORM_V1, enc.id, { poids: 70 }, 'completed')
    expect(await draft(enc.id, { poids: 99 })).toBeNull()
    const response = await findFormResponse(db, repos, enc.id, FORM_V1.code)
    expect(response?.status).toBe('completed')
    expect(response?.answers).toEqual({ poids: 70 })
    expect(await valueOf(enc.id, 'poids')).toBe(70)
  })

  it('is overwritten by the save that follows, which writes the facts', async () => {
    const enc = await newEncounter()
    await draft(enc.id, { poids: 61 })
    await save(FORM_V1, enc.id, { poids: 61 }, 'completed')
    expect(await valueOf(enc.id, 'poids')).toBe(61)
    expect((await findFormResponse(db, repos, enc.id, FORM_V1.code))?.status).toBe('completed')
  })
})

/**
 * A power cut, or a write that fails, part-way through a save. The response used to be written
 * "completed" first: the form then reopened without the typed values (a completed response is not a
 * draft to resume), and only the observations written before the cut were left.
 */
describe('a save cut off while it writes the observations', () => {
  /** The second observation write fails, as a power cut there would stop it. */
  function cutAtTheSecondObservation() {
    const create = repos.observations.create.bind(repos.observations)
    let calls = 0
    return vi.spyOn(repos.observations, 'create').mockImplementation((...args) => {
      calls++
      if (calls === 2) return Promise.reject(new Error('power cut'))
      return create(...args)
    })
  }

  it('leaves every typed answer in a response still in progress, for the form to resume', async () => {
    const enc = await newEncounter()
    const cut = cutAtTheSecondObservation()
    await expect(save(FORM_V1, enc.id, { poids: 61, taille: 160 }, 'completed')).rejects.toThrow(
      'power cut',
    )
    cut.mockRestore()

    const response = await findFormResponse(db, repos, enc.id, FORM_V1.code)
    expect(response?.status).toBe('in-progress')
    expect(response?.answers).toEqual({ poids: 61, taille: 160 })
  })

  it('is completed by the next save, without writing a value twice', async () => {
    const enc = await newEncounter()
    const cut = cutAtTheSecondObservation()
    await expect(save(FORM_V1, enc.id, { poids: 61, taille: 160 }, 'completed')).rejects.toThrow(
      'power cut',
    )
    cut.mockRestore()

    await save(FORM_V1, enc.id, { poids: 61, taille: 160 }, 'completed')
    expect((await findFormResponse(db, repos, enc.id, FORM_V1.code))?.status).toBe('completed')
    const obs = await encounterObservations(db, repos, enc.id)
    expect(obs.map((o) => [o.conceptCode, o.value]).sort()).toEqual([
      ['poids', 61],
      ['taille', 160],
    ])
  })
})
