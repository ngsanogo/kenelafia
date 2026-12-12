import { describe, it, expect } from 'vitest'
import { buildConsultationReport } from './consultationReport'
import type { Encounter, Observation, Patient } from '@kenelafia/domain/entities'
import { S } from '@/i18n'
import { inTimeZone } from '@/test/timeZone'

/**
 * Consultation report (step 1.11). The builder is PURE: same inputs → same output.
 * We check the assembly (identity, consultation, measurements) and above all two safety invariants:
 * DERIVED observations are excluded (the report reproduces exactly what was entered) and
 * `contentApproved` follows the 0.3 barrier (content is `draft` today → flagged as not validated).
 */

const patient = {
  readableId: 'CSK-1A2B3C',
  family: 'Traoré',
  given: ['Awa'],
  birthDate: '1998-05-10',
  birthDateEstimated: false,
  village: 'Kati',
  commune: 'Kati',
  phone: '00700000',
} as unknown as Patient

const encounter = {
  id: 'enc-1',
  type: { text: 'CPN 1' },
  periodStart: '2026-07-01T09:00:00.000Z',
  gestationalAgeDays: 170, // 24 SA + 2 j
  nextAppointmentDate: '2026-08-01',
} as unknown as Encounter

const observations = [
  { encounterId: 'enc-1', conceptCode: 'poids', value: 62, derived: false },
  // Derived (computed gestational age) → must be EXCLUDED from the report (we only reprint what was entered).
  { encounterId: 'enc-1', conceptCode: 'age-gestationnel-sa', value: 24, derived: true },
] as unknown as Observation[]

const input = {
  patient,
  encounter,
  observations,
  practitionerName: 'Dr Test',
  at: '2026-07-12T10:00:00.000Z',
}

describe('buildConsultationReport', () => {
  inTimeZone('UTC')

  it('assembles title, practitioner and issue date', () => {
    const d = buildConsultationReport(input)
    expect(d.title).toBe(S.documents.consultationReport)
    expect(d.practitionerName).toBe('Dr Test')
    expect(d.generatedAt).toBe('2026-07-12')
  })

  it('identity block: IPP and name', () => {
    const d = buildConsultationReport(input)
    const id = d.identity.find((f) => f.value === 'CSK-1A2B3C')
    expect(id).toBeDefined()
    expect(d.identity.some((f) => f.value === 'Traoré')).toBe(true)
  })

  it('consultation block: type, date, formatted gestational age, next appointment', () => {
    const d = buildConsultationReport(input)
    const values = d.encounter.map((f) => f.value)
    expect(values).toContain('CPN 1')
    expect(values).toContain('1 juil. 2026')
    expect(values).toContain('24 SA + 2 j') // derived from gestationalAgeDays via the flowsheet
    expect(values).toContain('1 août 2026')
  })

  it('measurements: what was entered is reproduced, derived values are excluded', () => {
    const d = buildConsultationReport(input)
    expect(d.observations).toHaveLength(1) // only « poids » (entered); the derived gestational age is excluded
    expect(d.observations[0]).toEqual({ label: 'Poids', unit: 'kg', value: '62' })
  })

  it('clinical content is not validated today (barrier 0.3) → contentApproved = false', () => {
    expect(buildConsultationReport(input).contentApproved).toBe(false)
  })

  it('a consultation with no measurement → empty observation list (no crash)', () => {
    const d = buildConsultationReport({ ...input, observations: [] })
    expect(d.observations).toEqual([])
  })
})

describe('buildConsultationReport — what a printed general consultation says', () => {
  inTimeZone('UTC')

  // A man, so the ANC-specific fields have no reason to render.
  const man = {
    ...patient,
    family: 'Traoré',
    given: ['Modibo'],
    gender: 'male',
    birthDate: '1980-06-30',
    birthDatePrecision: 'day',
  } as unknown as Patient
  const visit = {
    id: 'enc-mg',
    type: { coding: [{ system: 'x', code: 'MG' }], text: 'Consultation générale' },
    periodStart: '2026-10-14',
  } as unknown as Encounter
  // Stored in an order unrelated to the form (the plan first), as a sync can deliver them.
  const facts = [
    { encounterId: 'enc-mg', conceptCode: 'conduite-a-tenir', value: 'Repos, contrôle dans 7 jours' },
    { encounterId: 'enc-mg', conceptCode: 'diagnostic-general', value: 'PALUDISME' },
    { encounterId: 'enc-mg', conceptCode: 'ta-systolique', value: 128 },
    { encounterId: 'enc-mg', conceptCode: 'motif-consultation', value: 'Fièvre depuis 3 jours' },
  ] as unknown as Observation[]
  const report = () =>
    buildConsultationReport({
      patient: man,
      encounter: visit,
      observations: facts,
      practitionerName: 'Dr Amadou',
      at: '2026-10-14T10:00:00.000Z',
    })

  it('heads the identity block « Patient » for a man and « Patiente » for a woman', () => {
    expect(report().patientHeading).toBe('Patient')
    const woman = buildConsultationReport({ ...input, patient: { ...man, gender: 'female' } })
    expect(woman.patientHeading).toBe('Patiente')
  })

  it('prints a birth date known by its year alone as that year, never as a day nobody gave', () => {
    const known = { birthDate: '1980-07-01', birthDatePrecision: 'year', birthDateRaw: '1980' }
    const d = buildConsultationReport({
      ...input,
      patient: { ...man, ...known, birthDateEstimated: true } as Patient,
    })
    expect(d.identity.find((f) => f.label === S.patient.birthDate)?.value).toBe('1980 (~46 ans)')
  })

  it('writes dates the French way, not as ISO strings', () => {
    const d = report()
    expect(d.identity.find((f) => f.label === S.patient.birthDate)?.value).toBe('30 juin 1980 (46 ans)')
    expect(d.encounter.find((f) => f.label === S.documents.encounterDate)?.value).toBe('14 oct. 2026')
  })

  it('lists the lines in the order of the visit form: motive, measures, diagnosis, plan', () => {
    expect(report().observations.map((o) => o.label)).toEqual([
      'Motif de consultation',
      'Pression artérielle systolique',
      'Diagnostic codé',
      'Conduite à tenir / prescription',
    ])
  })

  it('prints the coded diagnosis by its label, with no ICD-10 code while no coding pack supplies one', () => {
    expect(report().observations.find((o) => o.label === 'Diagnostic codé')?.value).toBe('Paludisme')
  })
})
