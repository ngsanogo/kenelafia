import { describe, expect, it } from 'vitest'
import { grantIsActive, projectChartFacts, shareableFacts } from './ecosystemChart.js'

const PATIENT = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

describe('grantIsActive', () => {
  const grants = [{ patientPersonId: 'patient', granteePersonId: 'doctor', sourceSiteId: 'cabinet' }]

  it('opens only that clinician and that establishment', () => {
    expect(grantIsActive(grants, 'patient', 'doctor', 'cabinet')).toBe(true)
    expect(grantIsActive(grants, 'patient', 'colleague', 'cabinet')).toBe(false)
    expect(grantIsActive(grants, 'patient', 'doctor', 'centre')).toBe(false)
  })
})

describe('projectChartFacts', () => {
  const rows = [
    {
      id: 'enc-1',
      kind: 'Encounter',
      patientId: PATIENT,
      status: 'finished',
      periodStart: '2026-03-01T09:00:00.000Z',
      type: { text: 'Consultation' },
    },
    {
      id: 'enc-secret',
      kind: 'Encounter',
      patientId: PATIENT,
      status: 'finished',
      sensitive: true,
      periodStart: '2026-04-01T09:00:00.000Z',
      type: { text: 'Entretien' },
    },
    {
      id: 'cond-1',
      kind: 'Condition',
      patientId: PATIENT,
      clinicalStatus: 'active',
      recordedAt: '2026-03-01T09:10:00.000Z',
      label: 'Paludisme',
      encounterId: 'enc-1',
    },
    {
      id: 'cond-secret',
      kind: 'Condition',
      patientId: PATIENT,
      clinicalStatus: 'active',
      recordedAt: '2026-04-01T09:10:00.000Z',
      label: 'Suivi confidentiel',
      encounterId: 'enc-secret',
    },
    {
      id: 'rx',
      kind: 'Prescription',
      patientId: PATIENT,
      prescribedAt: '2026-03-01T09:20:00.000Z',
      status: 'active',
      lines: [{ label: 'Artéméther', dosage: '1 comprimé matin et soir' }],
      encounterId: 'enc-1',
    },
    {
      id: OTHER,
      kind: 'Condition',
      patientId: OTHER,
      clinicalStatus: 'active',
      recordedAt: '2026-05-01T09:00:00.000Z',
      label: 'Quelqu’un d’autre',
    },
  ]

  it('keeps this patient, drops another person, and marks the sensitive visit', () => {
    const facts = projectChartFacts(rows, PATIENT)
    expect(facts.map((fact) => fact.entityId)).toEqual([
      'cond-secret',
      'enc-secret',
      'rx',
      'cond-1',
      'enc-1',
    ])
    expect(facts.find((fact) => fact.entityId === 'enc-secret')?.sensitive).toBe(true)
    expect(facts.find((fact) => fact.entityId === 'cond-secret')?.sensitive).toBe(true)
    expect(facts.find((fact) => fact.entityId === 'cond-1')?.sensitive).toBe(false)
  })

  it('a grant carries the ordinary visit and leaves the sensitive one behind', () => {
    const shared = shareableFacts(projectChartFacts(rows, PATIENT))
    expect(shared.map((fact) => fact.entityId)).toEqual(['rx', 'cond-1', 'enc-1'])
  })
})

describe('projectChartFacts — a revised prescription', () => {
  const rx = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: 'Prescription',
    patientId: PATIENT,
    prescribedAt: '2026-03-01T09:20:00.000Z',
    status: 'active',
    lines: [{ label: 'Paracétamol', dosage: '1 cp x3/j' }],
    ...over,
  })

  it('names the replaced prescription as replaced, and keeps the revision running', () => {
    const facts = projectChartFacts([rx('rx-old'), rx('rx-new', { supersedes: 'rx-old' })], PATIENT)
    const status = (id: string) => facts.find((fact) => fact.entityId === id)?.status
    expect(status('rx-old')).toBe('superseded')
    expect(status('rx-new')).toBe('active')
  })

  it('keeps a cancelled replaced prescription cancelled, and ignores a deleted revision', () => {
    const cancelled = projectChartFacts(
      [rx('rx-old', { status: 'cancelled' }), rx('rx-new', { supersedes: 'rx-old' })],
      PATIENT,
    )
    expect(cancelled.find((fact) => fact.entityId === 'rx-old')?.status).toBe('cancelled')
    const deleted = projectChartFacts(
      [rx('rx-old'), rx('rx-new', { supersedes: 'rx-old', del: 1 })],
      PATIENT,
    )
    expect(deleted.find((fact) => fact.entityId === 'rx-old')?.status).toBe('active')
  })
})

describe('projectChartFacts: allergies', () => {
  const allergy = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    kind: 'AllergyIntolerance',
    patientId: PATIENT,
    allergenLabel: 'Pénicilline',
    reaction: 'urticaire',
    clinicalStatus: 'active',
    verificationStatus: 'confirmed',
    recordedAt: '2026-03-01T09:30:00.000Z',
    ...over,
  })
  const form = (allergiesSummary?: string) => ({
    id: PATIENT,
    kind: 'Patient',
    updatedAt: '2026-02-01T08:00:00.000Z',
    allergiesSummary,
  })

  it('says a recorded allergy with its reaction, and whether it is confirmed', () => {
    const facts = projectChartFacts(
      [allergy('a'), allergy('b', { verificationStatus: 'unconfirmed' })],
      PATIENT,
    )
    expect(facts).toEqual([
      expect.objectContaining({
        kind: 'allergy',
        title: 'Pénicilline',
        detail: 'urticaire',
        status: 'active',
      }),
      expect.objectContaining({ entityId: 'b', status: 'unconfirmed' }),
    ])
  })

  it('leaves out an allergy that was refuted', () => {
    expect(projectChartFacts([allergy('a', { verificationStatus: 'refuted' })], PATIENT)).toEqual([])
  })

  it('says the allergies written on the form as free text, whole however long', () => {
    const summary = `Iode ; ${'aspirine ; '.repeat(40)}latex`
    expect(projectChartFacts([form(summary)], PATIENT)).toEqual([
      expect.objectContaining({ kind: 'allergy', title: summary, status: 'free-text' }),
    ])
    expect(projectChartFacts([form('  '), form()], PATIENT)).toEqual([])
  })

  it('a grant carries them, except the one recorded during a sensitive visit', () => {
    const visit = {
      id: 'enc',
      kind: 'Encounter',
      patientId: PATIENT,
      status: 'finished',
      sensitive: true,
      periodStart: '2026-03-01T09:00:00.000Z',
    }
    const facts = projectChartFacts(
      [visit, allergy('a'), allergy('b', { encounterId: 'enc' }), form('Iode')],
      PATIENT,
    )
    expect(shareableFacts(facts).map((fact) => fact.entityId)).toEqual(['a', PATIENT])
  })
})

describe('projectChartFacts: medicines', () => {
  const rx = (lines: unknown[]) => ({
    id: 'rx',
    kind: 'Prescription',
    patientId: PATIENT,
    prescribedAt: '2026-03-01T09:20:00.000Z',
    status: 'active',
    lines,
  })
  const amoxicillin = {
    label: 'Amoxicilline 500 mg',
    dosage: '1 gélule',
    frequency: '3 fois par jour',
    durationDays: 7,
    quantity: 21,
    route: 'oral',
  }
  const paracetamol = {
    label: 'Paracétamol 1 g',
    dosage: '1 comprimé',
    asNeeded: true,
    asNeededReason: 'si fièvre',
    dispensedQuantity: 4,
  }

  it('names every medicine of a prescription, each beside its own posology', () => {
    const [fact] = projectChartFacts([rx([amoxicillin, paracetamol])], PATIENT)
    expect(fact.medicines).toEqual([
      amoxicillin,
      { label: 'Paracétamol 1 g', dosage: '1 comprimé', asNeeded: true, asNeededReason: 'si fièvre' },
    ])
    // What a workstation that does not read the list shows.
    expect(fact.title).toBe('')
    expect(fact.detail).toBe(
      'Amoxicilline 500 mg (1 gélule, 3 fois par jour) · Paracétamol 1 g (1 comprimé)',
    )
  })

  it('cuts none short, however many there are', () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({ label: `Médicament ${i}`, dosage: '1 cp/j' }))
    const [fact] = projectChartFacts([rx(lines)], PATIENT)
    expect(fact.medicines).toHaveLength(20)
    expect(fact.detail).toContain('Médicament 19 (1 cp/j)')
  })

  it('names a line by its molecule and strength when it has no label', () => {
    const [fact] = projectChartFacts(
      [rx([{ dci: 'Fer', strength: '60 mg', dosage: '1 cp/j' }])],
      PATIENT,
    )
    expect(fact).toMatchObject({ title: 'Fer 60 mg', detail: '1 cp/j' })
  })

  it('says what is taken outside the establishment’s prescriptions, but not an entry made in error', () => {
    const taken = (id: string, status: string) => ({
      id,
      kind: 'MedicationStatement',
      patientId: PATIENT,
      recordedAt: '2026-03-01T09:30:00.000Z',
      label: 'Warfarine',
      dosage: '1 comprimé le soir',
      status,
    })
    const facts = projectChartFacts(
      [taken('a', 'active'), taken('b', 'stopped'), taken('c', 'entered-in-error')],
      PATIENT,
    )
    expect(facts.map((f) => [f.entityId, f.kind, f.title, f.detail, f.status])).toEqual([
      ['a', 'treatment', 'Warfarine', '1 comprimé le soir', 'active'],
      ['b', 'treatment', 'Warfarine', '1 comprimé le soir', 'stopped'],
    ])
  })
})
