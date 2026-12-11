import { describe, expect, it } from 'vitest'
import type { MedicationLine, MedicationStatement, Prescription } from './entities'
import {
  compareUsualVsPrescribed,
  externalTreatmentLine,
  medicationMatchKey,
  reconciliationHasSignal,
} from './medicationReconciliation'

function line(
  partial: Partial<MedicationLine> & Pick<MedicationLine, 'label' | 'dosage'>,
): MedicationLine {
  return {
    label: partial.label,
    dosage: partial.dosage,
    code: partial.code,
    dci: partial.dci,
    strength: partial.strength,
    frequency: partial.frequency,
    durationDays: partial.durationDays,
    route: partial.route,
    quantity: partial.quantity,
    asNeeded: partial.asNeeded,
  }
}

function rx(id: string, prescribedAt: string, lines: MedicationLine[]): Prescription {
  return {
    id,
    kind: 'Prescription',
    siteId: 'site',
    originDeviceId: 'dev',
    version: 1,
    createdAt: prescribedAt,
    createdBy: 'u',
    createdDevice: 'dev',
    updatedAt: prescribedAt,
    updatedBy: 'u',
    updatedDevice: 'dev',
    updatedAtHlc: '1:0:dev',
    deletedAt: null,
    del: 0,
    schemaVersion: 1,
    patientId: 'p1',
    prescriberId: 'u',
    prescribedAt,
    status: 'active',
    lines,
  }
}

describe('medicationMatchKey', () => {
  it('prefers code, then DCI, then normalized label', () => {
    expect(medicationMatchKey({ label: 'X', code: 'MED-1' })).toBe('code:MED-1')
    expect(medicationMatchKey({ label: 'X', dci: 'Paracétamol' })).toBe('dci:paracétamol')
    expect(medicationMatchKey({ label: '  Amox  500  ' })).toBe('label:amox 500')
  })
})

describe('compareUsualVsPrescribed', () => {
  const amoxUsual = line({
    label: 'Amoxicilline',
    dci: 'Amoxicilline',
    dosage: '500 mg × 3/j',
    durationDays: 7,
  })
  const paraUsual = line({ label: 'Paracétamol', dci: 'Paracétamol', dosage: '1 g × 3/j' })

  it('classifies continued, changed, new and stopped', () => {
    const active = [rx('rx1', '2024-01-01T00:00:00.000Z', [amoxUsual, paraUsual])]
    const result = compareUsualVsPrescribed(active, [
      line({ label: 'Amoxicilline', dci: 'Amoxicilline', dosage: '1 g × 2/j', durationDays: 5 }),
      line({ label: 'Ibuprofène', dosage: '400 mg' }),
    ])
    expect(result.changed).toHaveLength(1)
    expect(result.changed[0]?.usual.line.dosage).toBe('500 mg × 3/j')
    expect(result.new.map((l) => l.label)).toEqual(['Ibuprofène'])
    expect(result.stopped.map((s) => s.line.dci)).toEqual(['Paracétamol'])
    expect(result.continued).toHaveLength(0)
  })

  it('marks identical posology as continued', () => {
    const active = [rx('rx1', '2024-01-01T00:00:00.000Z', [amoxUsual])]
    const result = compareUsualVsPrescribed(active, [
      line({ label: 'Amoxicilline', dci: 'Amoxicilline', dosage: '500 mg × 3/j', durationDays: 7 }),
    ])
    expect(result.continued).toHaveLength(1)
    expect(result.changed).toHaveLength(0)
    expect(result.stopped).toHaveLength(0)
    expect(result.new).toHaveLength(0)
  })

  it('excludes a prescription being revised from the usual set when asked', () => {
    const active = [
      rx('rx-old', '2024-01-01T00:00:00.000Z', [amoxUsual]),
      rx('rx-other', '2024-02-01T00:00:00.000Z', [paraUsual]),
    ]
    const result = compareUsualVsPrescribed(
      active,
      [line({ label: 'Paracétamol', dci: 'Paracétamol', dosage: '1 g × 3/j' })],
      { excludePrescriptionIds: ['rx-old'] },
    )
    expect(result.continued).toHaveLength(1)
    expect(result.stopped).toHaveLength(0)
    expect(result.new).toHaveLength(0)
  })

  it('reconciliationHasSignal is false only when empty', () => {
    expect(reconciliationHasSignal({ continued: [], changed: [], new: [], stopped: [] })).toBe(false)
    expect(
      reconciliationHasSignal({
        continued: [],
        changed: [],
        new: [line({ label: 'X', dosage: '1' })],
        stopped: [],
      }),
    ).toBe(true)
  })
})

describe('compareUsualVsPrescribed — external treatments', () => {
  function statement(
    partial: Partial<MedicationStatement> & Pick<MedicationStatement, 'id' | 'label'>,
  ): MedicationStatement {
    const at = '2024-02-01T00:00:00.000Z'
    return {
      kind: 'MedicationStatement',
      siteId: 'site',
      originDeviceId: 'dev',
      version: 1,
      createdAt: at,
      createdBy: 'u',
      createdDevice: 'dev',
      updatedAt: at,
      updatedBy: 'u',
      updatedDevice: 'dev',
      updatedAtHlc: '1:0:dev',
      deletedAt: null,
      del: 0,
      schemaVersion: 1,
      patientId: 'p1',
      status: 'active',
      recordedAt: at,
      source: 'self-medication',
      recordedBy: 'u',
      ...partial,
    }
  }

  it('lists a treatment taken outside as usual, named by its source, until it is prescribed here', () => {
    const ibu = statement({ id: 'ms1', label: 'Ibuprofène 400 mg', dci: 'Ibuprofène', dosage: '1 cp' })
    const untouched = compareUsualVsPrescribed([], [], { external: [ibu] })
    expect(untouched.stopped).toEqual([
      {
        line: { label: 'Ibuprofène 400 mg', dci: 'Ibuprofène', dosage: '1 cp' },
        prescribedAt: '2024-02-01T00:00:00.000Z',
        external: { statementId: 'ms1', source: 'self-medication' },
      },
    ])
    const taken = compareUsualVsPrescribed(
      [],
      [line({ label: 'Ibuprofène', dci: 'Ibuprofène', dosage: '1 cp' })],
      { external: [ibu] },
    )
    expect(taken.stopped).toEqual([])
    expect(taken.continued.map((p) => p.usual.external?.statementId)).toEqual(['ms1'])
  })

  it('reads only active ones, and a prescription of the same medicine wins', () => {
    const stopped = statement({ id: 'ms2', label: 'Plante X', status: 'stopped' })
    const para = statement({ id: 'ms3', label: 'Paracétamol', dci: 'Paracétamol' })
    const active = [
      rx('rx1', '2024-01-01T00:00:00.000Z', [
        line({ label: 'Paracétamol', dci: 'Paracétamol', dosage: '1 g' }),
      ]),
    ]
    const result = compareUsualVsPrescribed(active, [], { external: [stopped, para] })
    expect(result.stopped).toHaveLength(1)
    expect(result.stopped[0]?.prescriptionId).toBe('rx1')
    expect(result.stopped[0]?.external).toBeUndefined()
  })
})

describe('externalTreatmentLine', () => {
  it('carries what matching needs, and only that', () => {
    expect(
      externalTreatmentLine(
        { label: 'Paracétamol comprimé 500 mg', code: 'PARA-500', dci: undefined, dosage: undefined },
        'Paracétamol comprimé 500 mg (automédication)',
      ),
    ).toEqual({ label: 'Paracétamol comprimé 500 mg (automédication)', dosage: '', code: 'PARA-500' })
  })
})
