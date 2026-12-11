import { describe, expect, it } from 'vitest'
import { PREGNANCY_OBSERVATION_PREFIX, projectPregnancyFacts } from './pregnancyFacts'
import type { Pregnancy } from '@kenelafia/domain/entities'

function pregnancy(over: Partial<Pregnancy> = {}): Pregnancy {
  return {
    id: 'preg-1',
    kind: 'Pregnancy',
    siteId: 's',
    originDeviceId: 'd',
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'u',
    createdDevice: 'd',
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'u',
    updatedDevice: 'd',
    updatedAtHlc: '1',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    patientId: 'p-1',
    status: 'ongoing',
    lmp: '2026-01-01',
    ...over,
  }
}

const codeOf = (field: string) => `${PREGNANCY_OBSERVATION_PREFIX}|${field}`
const byCode = (facts: ReturnType<typeof projectPregnancyFacts>, field: string) =>
  facts.find((f) => f.sourceCode === codeOf(field))

describe('obstetric history reaches the research boundary', () => {
  it('exports the GPA counts, dated from the LMP', () => {
    const facts = projectPregnancyFacts([
      pregnancy({ gravida: 4, para: 2, abortions: 1, stillbirths: 1, livingChildren: 2 }),
    ])
    expect(byCode(facts, 'gravida')).toMatchObject({
      domain: 'observation',
      valueAsNumber: 4,
      startDate: '2026-01-01',
    })
    expect(byCode(facts, 'para')?.valueAsNumber).toBe(2)
    expect(byCode(facts, 'abortions')?.valueAsNumber).toBe(1)
    expect(byCode(facts, 'stillbirths')?.valueAsNumber).toBe(1)
    expect(byCode(facts, 'livingChildren')?.valueAsNumber).toBe(2)
  })

  it('exports the delivery outcome, dated from the delivery itself', () => {
    const facts = projectPregnancyFacts([
      pregnancy({
        status: 'completed',
        deliveryDate: '2026-10-05',
        deliveryMode: 'VOIE_HAUTE',
        deliveryOutcome: 'NE_VIVANT',
      }),
    ])
    expect(byCode(facts, 'deliveryMode')).toMatchObject({
      valueAsString: 'VOIE_HAUTE',
      startDate: '2026-10-05',
    })
    expect(byCode(facts, 'deliveryOutcome')?.valueAsString).toBe('NE_VIVANT')
    expect(byCode(facts, 'status')?.valueAsString).toBe('completed')
  })

  it('encodes a prior caesarean as a controlled boolean, never as prose', () => {
    expect(
      byCode(projectPregnancyFacts([pregnancy({ priorCesarean: true })]), 'priorCesarean'),
    ).toMatchObject({ valueAsString: 'true' })
    expect(
      byCode(projectPregnancyFacts([pregnancy({ priorCesarean: false })]), 'priorCesarean'),
    ).toMatchObject({ valueAsString: 'false' })
  })

  it('never exports the free-text delivery notes', () => {
    const facts = projectPregnancyFacts([
      pregnancy({
        deliveryDate: '2026-10-05',
        deliveryNotes: 'Accouchement à domicile assisté par Mme Traoré, village de Kati',
      }),
    ])
    const dump = JSON.stringify(facts)
    expect(dump, 'PHI').not.toContain('Traoré')
    expect(dump, 'PHI').not.toContain('Kati')
  })

  it('never exports LMP or EDD as VALUES (that would invert the date shift)', () => {
    // A raw date-value compared to the shifted event date would reveal the patient's secret shift.
    const facts = projectPregnancyFacts([pregnancy({ lmp: '2026-01-01', edd: '2026-10-08' })])
    expect(facts.some((f) => f.valueAsString === '2026-10-08')).toBe(false)
    expect(facts.some((f) => f.valueAsString === '2026-01-01')).toBe(false)
  })

  it('skips history facts entirely when there is no LMP to date them from', () => {
    // Publishing an undated fact would mean inventing a date the shift could not protect.
    const facts = projectPregnancyFacts([pregnancy({ lmp: undefined, gravida: 3 })])
    expect(byCode(facts, 'gravida')).toBeUndefined()
  })

  it('gives every fact a distinct source id', () => {
    const facts = projectPregnancyFacts([
      pregnancy({ gravida: 4, para: 2, deliveryDate: '2026-10-05', deliveryMode: 'VOIE_HAUTE' }),
    ])
    expect(new Set(facts.map((f) => f.sourceId)).size).toBe(facts.length)
  })
})
