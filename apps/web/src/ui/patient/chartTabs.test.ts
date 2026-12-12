import { describe, expect, it } from 'vitest'
import { chartTabSpecs, showDeliveryTab } from './chartTabs'

const ALL = {
  summary: true,
  clinical: true,
  prescriptions: true,
  imaging: true,
  delivery: true,
  appointments: true,
  documents: true,
  billing: true,
}

describe('chartTabSpecs', () => {
  it('puts the visit before the folder, and breaks the strip at Identité', () => {
    const specs = chartTabSpecs(ALL)
    const ids = specs.map((s) => s.id)
    expect(ids).toEqual([
      'resume',
      'clinical',
      'prescriptions',
      'imaging',
      'delivery',
      'identity',
      'appointments',
      'documents',
      'billing',
    ])
    expect(specs.find((s) => s.id === 'identity')?.groupStart).toBe(true)
    expect(specs.filter((s) => s.groupStart).map((s) => s.id)).toEqual(['identity'])
  })

  it('drops a module the site or the reader does not have, without leaving a hole', () => {
    const ids = chartTabSpecs({
      ...ALL,
      clinical: false,
      imaging: false,
      billing: false,
      documents: false,
    }).map((s) => s.id)
    expect(ids).toEqual(['resume', 'prescriptions', 'delivery', 'identity', 'appointments'])
  })

  it('has no appointments tab at a facility that does not run the agenda', () => {
    const ids = chartTabSpecs({ ...ALL, appointments: false }).map((s) => s.id)
    expect(ids).not.toContain('appointments')
    expect(ids.slice(-3)).toEqual(['identity', 'documents', 'billing'])
  })
})

describe('chartTabSpecs — a reader without the clinical record', () => {
  it('opens on the folder: no Résumé, no visit tab, and no break before the first tab', () => {
    const specs = chartTabSpecs({
      summary: false,
      clinical: false,
      prescriptions: false,
      imaging: false,
      delivery: false,
      appointments: true,
      documents: false,
      billing: true,
    })
    expect(specs.map((s) => s.id)).toEqual(['identity', 'appointments', 'billing'])
    expect(specs.filter((s) => s.groupStart)).toEqual([])
  })
})

describe('showDeliveryTab', () => {
  it('keeps the tab for a woman, and for a sex the chart will not guess about', () => {
    for (const gender of ['female', 'other', 'unknown'] as const) {
      expect(showDeliveryTab({ clinicalReader: true, gender, obstetric: 'absent', pinned: false })).toBe(
        true,
      )
    }
  })

  it('hides it on a male chart once the read proves there is no obstetric record', () => {
    expect(
      showDeliveryTab({ clinicalReader: true, gender: 'male', obstetric: 'absent', pinned: false }),
    ).toBe(false)
    // Still hidden while the read is in flight — otherwise the tab flashes, then vanishes.
    expect(
      showDeliveryTab({ clinicalReader: true, gender: 'male', obstetric: 'pending', pinned: false }),
    ).toBe(false)
  })

  it('keeps it when a male chart already holds a pregnancy or a delivery, or the read failed', () => {
    expect(
      showDeliveryTab({ clinicalReader: true, gender: 'male', obstetric: 'present', pinned: false }),
    ).toBe(true)
    expect(
      showDeliveryTab({
        clinicalReader: true,
        gender: 'male',
        obstetric: 'unreadable',
        pinned: false,
      }),
    ).toBe(true)
  })

  it('keeps a labour-ward deep link on screen before the read returns', () => {
    expect(
      showDeliveryTab({ clinicalReader: true, gender: 'male', obstetric: 'pending', pinned: true }),
    ).toBe(true)
  })

  it('never shows it to a reader who cannot open the clinical record', () => {
    expect(
      showDeliveryTab({ clinicalReader: false, gender: 'female', obstetric: 'present', pinned: true }),
    ).toBe(false)
  })
})
