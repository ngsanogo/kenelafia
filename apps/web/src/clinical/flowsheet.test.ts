import { describe, expect, it } from 'vitest'
import type { Encounter, Observation } from '@kenelafia/domain/entities'
import { conceptToCodeable } from './registry'
import { buildFlowsheet } from './flowsheet'
import { S } from '@/i18n'

/**
 * Direct coverage of the flowsheet matrix: column order, row order, the gestational age on each
 * column, and how a coded value is rendered — what a clinician reads a flowsheet for, and what a
 * column in the wrong order would silently get backwards.
 */

const meta = {
  siteId: 's',
  originDeviceId: 'd',
  version: 1,
  createdAt: '2026-04-01',
  createdBy: 'u',
  createdDevice: 'd',
  updatedAt: '2026-04-01',
  updatedBy: 'u',
  updatedDevice: 'd',
  updatedAtHlc: '0:0:d',
  deletedAt: null,
  del: 0 as const,
  schemaVersion: 1,
}

function encounter(id: string, periodStart: string, gestationalAgeDays?: number): Encounter {
  return {
    ...meta,
    id,
    kind: 'Encounter',
    patientId: 'p1',
    pregnancyId: 'pg1',
    type: { coding: [{ system: 's', code: 'CPN' }], text: 'CPN' },
    status: 'finished',
    periodStart,
    gestationalAgeDays,
  }
}

function observation(
  id: string,
  encounterId: string,
  conceptCode: string,
  value: Observation['value'],
  over: Partial<Observation> = {},
): Observation {
  return {
    ...meta,
    id,
    kind: 'Observation',
    patientId: 'p1',
    encounterId,
    pregnancyId: 'pg1',
    code: conceptToCodeable(conceptCode),
    conceptCode,
    valueType: 'quantity',
    value,
    status: 'final',
    effectiveDateTime: '2026-04-01',
    ...over,
  }
}

describe('buildFlowsheet — columns are visits', () => {
  it('orders columns chronologically whatever order the encounters arrive in', () => {
    const sheet = buildFlowsheet(
      [encounter('e3', '2026-06-01'), encounter('e1', '2026-04-01'), encounter('e2', '2026-05-01')],
      [],
    )
    expect(sheet.columns.map((c) => c.encounterId)).toEqual(['e1', 'e2', 'e3'])
    expect(sheet.columns.map((c) => c.date)).toEqual(['2026-04-01', '2026-05-01', '2026-06-01'])
  })

  it('breaks a same-day tie by id, so two visits on one day keep a stable order', () => {
    const sheet = buildFlowsheet([encounter('e-b', '2026-04-01'), encounter('e-a', '2026-04-01')], [])
    expect(sheet.columns.map((c) => c.encounterId)).toEqual(['e-a', 'e-b'])
  })

  it('carries the frozen gestational age, as days and as a label', () => {
    const sheet = buildFlowsheet([encounter('e1', '2026-04-01', 170)], [])
    expect(sheet.columns[0].gaDays).toBe(170)
    expect(sheet.columns[0].gaLabel).toBe('24 SA + 2 j') // 170 = 24 × 7 + 2
  })

  it('leaves the label absent when the visit carries no gestational age', () => {
    const sheet = buildFlowsheet([encounter('e1', '2026-04-01')], [])
    expect(sheet.columns[0].gaLabel).toBeUndefined()
    expect(sheet.columns[0].gaDays).toBeUndefined()
  })
})

describe('buildFlowsheet — rows are concepts', () => {
  const encounters = [encounter('e1', '2026-04-01', 90), encounter('e2', '2026-05-01', 120)]

  it('follows dictionary order, not the order observations were recorded', () => {
    // 'poids' precedes 'ta-systolique' in the concept dictionary; feed them the other way round.
    const sheet = buildFlowsheet(encounters, [
      observation('o1', 'e1', 'ta-systolique', 120),
      observation('o2', 'e1', 'poids', 60),
    ])
    expect(sheet.rows.map((r) => r.conceptCode)).toEqual(['poids', 'ta-systolique'])
  })

  it('writes a measure and a yes or no as the interface does', () => {
    const sheet = buildFlowsheet(encounters, [
      observation('o1', 'e1', 'poids', 62.5),
      observation('o2', 'e1', 'reference-evacuation', true),
    ])
    const shown = new Map(sheet.rows.map((r) => [r.conceptCode, r.cells[0]]))
    expect(shown.get('poids')).toEqual({ display: '62,5', numeric: 62.5 })
    expect(shown.get('reference-evacuation')?.display).toBe(S.common.yes)
  })

  it('aligns each cell with its visit and leaves a gap where nothing was measured', () => {
    const sheet = buildFlowsheet(encounters, [
      observation('o1', 'e1', 'poids', 60),
      observation('o2', 'e2', 'poids', 62),
      observation('o3', 'e2', 'ta-systolique', 130),
    ])
    const weight = sheet.rows.find((r) => r.conceptCode === 'poids')
    const systolic = sheet.rows.find((r) => r.conceptCode === 'ta-systolique')
    expect(weight?.cells.map((c) => c?.numeric)).toEqual([60, 62])
    expect(systolic?.cells.map((c) => c?.numeric)).toEqual([undefined, 130])
  })

  it('resolves the short label and the unit from the dictionary', () => {
    const sheet = buildFlowsheet(encounters, [observation('o1', 'e1', 'ta-systolique', 120)])
    expect(sheet.rows[0].label).toBe('PAS') // frLabelShort, not the full 'Pression artérielle…'
    expect(sheet.rows[0].unit).toBe('mmHg')
  })

  it('renders a coded value through its answer set, never as the raw code', () => {
    const sheet = buildFlowsheet(encounters, [
      observation('o1', 'e1', 'oedemes', 'MEMBRES_INFERIEURS', { valueType: 'code' }),
    ])
    expect(sheet.rows[0].cells[0]?.display).toBe('Membres inférieurs')
    expect(sheet.rows[0].cells[0]?.numeric).toBeUndefined()
  })

  it('marks a row graphable only when it holds a number', () => {
    const sheet = buildFlowsheet(encounters, [
      observation('o1', 'e1', 'poids', 60),
      observation('o2', 'e1', 'oedemes', 'ABSENTS', { valueType: 'code' }),
    ])
    expect(sheet.rows.find((r) => r.conceptCode === 'poids')?.graphable).toBe(true)
    expect(sheet.rows.find((r) => r.conceptCode === 'oedemes')?.graphable).toBe(false)
  })
})

describe('buildFlowsheet — what it deliberately excludes', () => {
  it('drops DERIVED observations: a flowsheet shows what was measured', () => {
    // Gestational age, EDD and BMI are recomputed from other fields; showing them as a measured
    // row would put a calculation beside the values it was calculated from.
    const sheet = buildFlowsheet(
      [encounter('e1', '2026-04-01', 90)],
      [observation('o1', 'e1', 'poids', 60), observation('o2', 'e1', 'imc', 22, { derived: true })],
    )
    expect(sheet.rows.map((r) => r.conceptCode)).toEqual(['poids'])
  })

  it('ignores an observation whose visit is not in the column set', () => {
    // A pregnancy-scoped observation list can name an encounter outside the requested range;
    // placing it would silently shift a whole row by one column.
    const sheet = buildFlowsheet(
      [encounter('e1', '2026-04-01')],
      [observation('o1', 'e-elsewhere', 'poids', 60)],
    )
    expect(sheet.rows).toEqual([])
  })

  it('drops a CANCELLED visit and its measurements (they must not chart into the carnet)', () => {
    const cancelled = { ...encounter('e-cancelled', '2026-04-08'), status: 'cancelled' as const }
    const sheet = buildFlowsheet(
      [encounter('e-live', '2026-04-01'), cancelled],
      [
        observation('o1', 'e-live', 'ta-systolique', 120),
        observation('o2', 'e-cancelled', 'ta-systolique', 200), // measured then the visit was cancelled
      ],
    )
    // Only the live visit is a column, and the cancelled visit's 200 never reaches a cell.
    expect(sheet.columns.map((c) => c.encounterId)).toEqual(['e-live'])
    const row = sheet.rows.find((r) => r.conceptCode === 'ta-systolique')
    expect(row?.cells.map((c) => c?.numeric)).toEqual([120])
  })

  it('drops an entered-in-error observation on a live visit', () => {
    const sheet = buildFlowsheet(
      [encounter('e1', '2026-04-01')],
      [
        observation('o1', 'e1', 'ta-systolique', 120),
        observation('o2', 'e1', 'ta-systolique', 999, { status: 'entered-in-error' }),
      ],
    )
    // The 999 correction is withdrawn; only the good value remains in the cell.
    const row = sheet.rows.find((r) => r.conceptCode === 'ta-systolique')
    expect(row?.cells.map((c) => c?.numeric)).toEqual([120])
  })

  it('returns an empty matrix rather than throwing when there is nothing yet', () => {
    expect(buildFlowsheet([], [])).toEqual({ columns: [], rows: [] })
  })
})
