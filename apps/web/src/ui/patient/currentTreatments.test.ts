import { describe, expect, it } from 'vitest'
import { currentTreatments } from './currentTreatments'

const amox = { label: 'Amoxicilline gélule 500 mg', dosage: '1 gél x3 pendant 7 jours' }

describe('currentTreatments', () => {
  it('names a renewed medication once, with the count and the latest date', () => {
    const list = currentTreatments([
      { prescribedAt: '2026-12-10T09:00:00.000Z', lines: [amox] },
      {
        prescribedAt: '2026-12-17T09:00:00.000Z',
        lines: [{ ...amox, dosage: ' 1 gél  x3 pendant 7 jours' }],
      },
      { prescribedAt: '2026-12-03T09:00:00.000Z', lines: [amox] },
    ])
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ count: 3, lastPrescribedAt: '2026-12-17T09:00:00.000Z' })
  })

  it('keeps another dosage, and another medication, on its own line, latest first', () => {
    const list = currentTreatments([
      {
        prescribedAt: '2026-12-17T09:00:00.000Z',
        lines: [{ label: 'Paracétamol comprimé 500 mg', dosage: '1 cp x3' }],
      },
      { prescribedAt: '2026-12-10T09:00:00.000Z', lines: [amox] },
      { prescribedAt: '2026-12-12T09:00:00.000Z', lines: [{ ...amox, dosage: '2 gél x2' }] },
    ])
    expect(list.map((t) => [t.line.label, t.line.dosage, t.count])).toEqual([
      ['Paracétamol comprimé 500 mg', '1 cp x3', 1],
      [amox.label, '2 gél x2', 1],
      [amox.label, amox.dosage, 1],
    ])
  })

  it('counts a prescription once even when it repeats a line', () => {
    const list = currentTreatments([{ prescribedAt: '2026-12-17T09:00:00.000Z', lines: [amox, amox] }])
    expect(list).toEqual([expect.objectContaining({ count: 1 })])
  })
})
