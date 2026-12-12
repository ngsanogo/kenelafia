import { describe, expect, it } from 'vitest'
import { payloadInvariantViolation } from './payloadInvariants.js'
import type { EntityKind, WireChange, WriteOp } from './types.js'
import { ENTITY_KIND_SET } from './validation.js'

/** Well-formed envelope; only `entityType`, `op` and `patch` matter here. */
function change(
  entityType: EntityKind,
  patch: Record<string, unknown>,
  op: WriteOp = 'create',
): WireChange {
  return {
    changeId: '11111111-1111-4111-8111-111111111111',
    entityType,
    entityId: '22222222-2222-4222-8222-222222222222',
    category: 'clinical',
    op,
    version: 1,
    baseVersion: null,
    hlc: '000000000000001:00001:dev',
    deviceId: '33333333-3333-4333-8333-333333333333',
    siteId: 'cscom-test',
    authorId: '44444444-4444-4444-8444-444444444444',
    wallClock: '2026-08-08T10:00:00.000Z',
    changedFields: Object.keys(patch),
    patch,
  } as unknown as WireChange
}

/** Accepted prescription baseline — each test sabotages one field. */
function validPrescription(): Record<string, unknown> {
  return {
    kind: 'Prescription',
    patientId: '55555555-5555-4555-8555-555555555555',
    prescriberId: '66666666-6666-4666-8666-666666666666',
    prescribedAt: '2026-08-08T09:30:00.000Z',
    status: 'active',
    lines: [
      { label: 'Amoxicilline 500 mg', dosage: '1 gélule matin et soir', durationDays: 7, quantity: 14 },
    ],
  }
}

describe('payloadInvariantViolation — the reference payload', () => {
  it('accepts a well-formed prescription (else every sabotage below proves nothing)', () => {
    expect(payloadInvariantViolation(change('Prescription', validPrescription()))).toBeNull()
  })

  it('accepts a line carrying only the two required fields', () => {
    const patch = { ...validPrescription(), lines: [{ label: 'ORS', dosage: '1 sachet' }] }
    expect(payloadInvariantViolation(change('Prescription', patch))).toBeNull()
  })

  it('accepts an empty line list — a prescription with nothing on it is odd, not incoherent', () => {
    const patch = { ...validPrescription(), lines: [] }
    expect(payloadInvariantViolation(change('Prescription', patch))).toBeNull()
  })
})

describe('payloadInvariantViolation — medication lines', () => {
  it('refuses a line whose posology is empty (the audit M3 case)', () => {
    const patch = { ...validPrescription(), lines: [{ label: 'Amoxicilline 500 mg', dosage: '' }] }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines[0].dosage',
      code: 'invariant.blank',
    })
  })

  it('refuses a posology that is whitespace only — `!== ""` is not the same bar as non-blank', () => {
    const patch = { ...validPrescription(), lines: [{ label: 'Amoxicilline', dosage: '   \t ' }] }
    expect(payloadInvariantViolation(change('Prescription', patch))?.code).toBe('invariant.blank')
  })

  it('refuses a blank label', () => {
    const patch = { ...validPrescription(), lines: [{ label: ' ', dosage: '1 le soir' }] }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines[0].label',
      code: 'invariant.blank',
    })
  })

  it('names the OFFENDING index, not the first line', () => {
    const patch = {
      ...validPrescription(),
      lines: [
        { label: 'Amoxicilline', dosage: '1 matin' },
        { label: 'Paracétamol', dosage: '1 si douleur' },
        { label: 'Métronidazole', dosage: '' },
      ],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))?.field).toBe('lines[2].dosage')
  })

  it('refuses `lines` that is not an array', () => {
    const patch = { ...validPrescription(), lines: 'Amoxicilline 500 mg' }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines',
      code: 'invariant.invalid_type',
    })
  })

  it.each([
    ['a string', 'not-a-line'],
    ['null', null],
    ['a nested array', []],
  ])('refuses a line that is %s', (_label, line) => {
    const patch = { ...validPrescription(), lines: [line] }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines[0]',
      code: 'invariant.invalid_type',
    })
  })

  it('refuses a negative dispensed quantity', () => {
    const patch = {
      ...validPrescription(),
      lines: [{ label: 'Amoxicilline', dosage: '1 matin', dispensedQuantity: -5 }],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines[0].dispensedQuantity',
      code: 'invariant.out_of_range',
    })
  })

  it('accepts a dispensed quantity of 0 — nothing dispensed yet is a real state', () => {
    const patch = {
      ...validPrescription(),
      lines: [{ label: 'Amoxicilline', dosage: '1 matin', dispensedQuantity: 0 }],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))).toBeNull()
  })

  it('refuses a prescribed quantity of 0 — `remainingQuantity` reads it as "no cap prescribed"', () => {
    const patch = {
      ...validPrescription(),
      lines: [{ label: 'Amoxicilline', dosage: '1 matin', quantity: 0 }],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))?.code).toBe('invariant.out_of_range')
  })

  it.each([
    ['zero', 0],
    ['negative', -3],
    ['fractional', 2.5],
  ])('refuses a %s duration in days', (_label, durationDays) => {
    const patch = {
      ...validPrescription(),
      lines: [{ label: 'Amoxicilline', dosage: '1 matin', durationDays }],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines[0].durationDays',
      code: 'invariant.out_of_range',
    })
  })

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('refuses %s as a quantity', (_label, quantity) => {
    const patch = {
      ...validPrescription(),
      lines: [{ label: 'Amoxicilline', dosage: '1 matin', quantity }],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))?.code).toBe('invariant.out_of_range')
  })

  it('refuses a route outside the closed vocabulary', () => {
    const patch = {
      ...validPrescription(),
      lines: [{ label: 'Amoxicilline', dosage: '1 matin', route: 'intrathecal' }],
    }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'lines[0].route',
      code: 'invariant.unknown_value',
    })
  })

  it('accepts every route the domain declares', () => {
    for (const route of [
      'oral',
      'iv',
      'im',
      'sc',
      'intradermal',
      'cutaneous',
      'ophthalmic',
      'otic',
      'nasal',
      'rectal',
      'vaginal',
      'inhaled',
      'sublingual',
      'other',
    ]) {
      const patch = {
        ...validPrescription(),
        lines: [{ label: 'X', dosage: '1', route }],
      }
      expect(payloadInvariantViolation(change('Prescription', patch)), route).toBeNull()
    }
  })
})

describe('payloadInvariantViolation — prescription head fields', () => {
  it('refuses a status outside the closed vocabulary', () => {
    const patch = { ...validPrescription(), status: 'draft' }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'status',
      code: 'invariant.unknown_value',
    })
  })

  it('refuses an unparseable prescribedAt', () => {
    const patch = { ...validPrescription(), prescribedAt: 'hier matin' }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'prescribedAt',
      code: 'invariant.invalid_date',
    })
  })

  it('refuses a patientId that is not a UUID v4', () => {
    const patch = { ...validPrescription(), patientId: "'; DROP TABLE entities; --" }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'patientId',
      code: 'invariant.invalid_uuid_v4',
    })
  })
})

describe('payloadInvariantViolation — field-wise updates', () => {
  it('accepts a partial update that touches one field, absence meaning "unchanged"', () => {
    const violation = payloadInvariantViolation(
      change('Prescription', { status: 'completed' }, 'update'),
    )
    expect(violation).toBeNull()
  })

  it('still refuses a bad field inside a partial update', () => {
    const violation = payloadInvariantViolation(
      change('Prescription', { lines: [{ label: 'X', dosage: '' }] }, 'update'),
    )
    expect(violation?.code).toBe('invariant.blank')
  })

  it('skips CONTENT checks on a delete — a tombstone carries no fields', () => {
    const tombstone = { del: 1, deletedAt: '2026-08-08T10:00:00.000Z', lines: 'gone' }
    expect(payloadInvariantViolation(change('Prescription', tombstone, 'delete'))).toBeNull()
  })
})

describe('payloadInvariantViolation — the universal kind discriminant', () => {
  it('refuses a payload whose kind contradicts the routed entityType', () => {
    const patch = { ...validPrescription(), kind: 'Observation' }
    expect(payloadInvariantViolation(change('Prescription', patch))).toEqual({
      field: 'kind',
      code: 'invariant.kind_mismatch',
    })
  })

  it('applies to a kind that declares no content invariant of its own', () => {
    expect(payloadInvariantViolation(change('Encounter', { kind: 'Patient' }))).toEqual({
      field: 'kind',
      code: 'invariant.kind_mismatch',
    })
  })

  it('still refuses a mismatched kind on a delete', () => {
    expect(
      payloadInvariantViolation(change('Prescription', { kind: 'Encounter', del: 1 }, 'delete')),
    ).toEqual({ field: 'kind', code: 'invariant.kind_mismatch' })
  })

  it('accepts an absent kind — an update patch carries only what changed', () => {
    expect(
      payloadInvariantViolation(change('Prescription', { status: 'cancelled' }, 'update')),
    ).toBeNull()
  })
})

describe('payloadInvariantViolation — coverage of the taxonomy', () => {
  /** Every declared kind must return a verdict without throwing (a crash fails the whole push). */
  it('returns a verdict for every entity kind without throwing', () => {
    for (const kind of Object.keys(ENTITY_KIND_SET) as EntityKind[]) {
      expect(() => payloadInvariantViolation(change(kind, { some: 'field' }))).not.toThrow()
      expect(payloadInvariantViolation(change(kind, { kind }))).toBeNull()
    }
  })

  it('ignores a non-object patch — the envelope validator already owns that rejection', () => {
    const bad = { ...change('Prescription', {}), patch: 'not-an-object' } as unknown as WireChange
    expect(payloadInvariantViolation(bad)).toBeNull()
  })
})

describe('payloadInvariantViolation — clinical chart kinds', () => {
  it('refuses a non-UUID patientId on Encounter / Observation / Allergy', () => {
    expect(payloadInvariantViolation(change('Encounter', { patientId: 'not-a-uuid' }))).toEqual({
      field: 'patientId',
      code: 'invariant.invalid_uuid_v4',
    })
    expect(payloadInvariantViolation(change('Observation', { patientId: 'not-a-uuid' }))).toEqual({
      field: 'patientId',
      code: 'invariant.invalid_uuid_v4',
    })
    expect(payloadInvariantViolation(change('AllergyIntolerance', { patientId: 'not-a-uuid' }))).toEqual(
      { field: 'patientId', code: 'invariant.invalid_uuid_v4' },
    )
  })

  it('refuses an unknown Encounter status and a blank Patient family', () => {
    expect(payloadInvariantViolation(change('Encounter', { status: 'scheduled' }))).toEqual({
      field: 'status',
      code: 'invariant.unknown_value',
    })
    expect(payloadInvariantViolation(change('Patient', { family: '   ' }))).toEqual({
      field: 'family',
      code: 'invariant.blank',
    })
  })

  it('accepts the sensitive mark of an Encounter only as a boolean', () => {
    expect(payloadInvariantViolation(change('Encounter', { sensitive: true }, 'update'))).toBeNull()
    expect(payloadInvariantViolation(change('Encounter', { sensitive: false }, 'update'))).toBeNull()
    for (const malformed of ['true', 'yes', 1, null]) {
      expect(payloadInvariantViolation(change('Encounter', { sensitive: malformed }, 'update'))).toEqual(
        { field: 'sensitive', code: 'invariant.invalid_type' },
      )
    }
  })

  it('checks an external treatment: patient, source, status, a name and an instant', () => {
    const patientId = '00000000-0000-4000-8000-0000000000ae'
    const ok = {
      patientId,
      status: 'active',
      source: 'traditional',
      label: 'Tisane de kinkéliba',
      recordedAt: '2026-12-11T10:00:00.000Z',
    }
    expect(payloadInvariantViolation(change('MedicationStatement', ok))).toBeNull()
    expect(
      payloadInvariantViolation(change('MedicationStatement', { status: 'stopped' }, 'update')),
    ).toBeNull()
    expect(
      payloadInvariantViolation(change('MedicationStatement', { ...ok, source: 'pharmacy' })),
    ).toEqual({ field: 'source', code: 'invariant.unknown_value' })
    expect(
      payloadInvariantViolation(change('MedicationStatement', { ...ok, status: 'completed' })),
    ).toEqual({ field: 'status', code: 'invariant.unknown_value' })
    expect(payloadInvariantViolation(change('MedicationStatement', { ...ok, label: '  ' }))).toEqual({
      field: 'label',
      code: 'invariant.blank',
    })
    expect(
      payloadInvariantViolation(change('MedicationStatement', { ...ok, patientId: 'someone' })),
    ).toEqual({ field: 'patientId', code: 'invariant.invalid_uuid_v4' })
    expect(
      payloadInvariantViolation(change('MedicationStatement', { ...ok, recordedAt: 'today' })),
    ).toEqual({ field: 'recordedAt', code: 'invariant.invalid_date' })
  })

  it('accepts a coherent Encounter / Immunization / Condition head', () => {
    const patientId = '00000000-0000-4000-8000-0000000000aa'
    expect(
      payloadInvariantViolation(
        change('Encounter', {
          patientId,
          status: 'finished',
          periodStart: '2026-01-01T10:00:00Z',
        }),
      ),
    ).toBeNull()
    expect(
      payloadInvariantViolation(change('Immunization', { patientId, status: 'completed' })),
    ).toBeNull()
    expect(
      payloadInvariantViolation(
        change('Condition', {
          patientId,
          clinicalStatus: 'active',
          code: 'dx-1',
          label: 'Hypertension',
        }),
      ),
    ).toBeNull()
  })

  it('refuses unknown Appointment / ImagingOrder / Consent / Procedure vocabularies', () => {
    const patientId = '00000000-0000-4000-8000-0000000000aa'
    expect(payloadInvariantViolation(change('Appointment', { patientId, status: 'maybe' }))).toEqual({
      field: 'status',
      code: 'invariant.unknown_value',
    })
    expect(payloadInvariantViolation(change('ImagingOrder', { patientId, modality: 'pet' }))).toEqual({
      field: 'modality',
      code: 'invariant.unknown_value',
    })
    expect(payloadInvariantViolation(change('Consent', { patientId, purpose: 'marketing' }))).toEqual({
      field: 'purpose',
      code: 'invariant.unknown_value',
    })
    expect(payloadInvariantViolation(change('Procedure', { patientId, category: 'massage' }))).toEqual({
      field: 'category',
      code: 'invariant.unknown_value',
    })
  })

  it('takes an imaging report reading only whole: who, when, and which signed version', () => {
    const patientId = '00000000-0000-4000-8000-0000000000ab'
    const reading = {
      userId: '00000000-0000-4000-8000-0000000000ac',
      userName: 'Dr Exemple',
      at: '2026-12-11T10:00:00.000Z',
      contentHash: 'a'.repeat(64),
    }
    const ack = (reportAcknowledgement: unknown) =>
      payloadInvariantViolation(change('ImagingOrder', { patientId, reportAcknowledgement }))
    expect(ack(reading)).toBeNull()
    expect(ack('read')).toEqual({ field: 'reportAcknowledgement', code: 'invariant.invalid_type' })
    const { contentHash: _omitted, ...withoutVersion } = reading
    expect(ack(withoutVersion)).toEqual({
      field: 'reportAcknowledgement.contentHash',
      code: 'invariant.blank',
    })
    expect(ack({ ...reading, userId: 'someone' })).toEqual({
      field: 'reportAcknowledgement.userId',
      code: 'invariant.invalid_uuid_v4',
    })
    expect(ack({ ...reading, at: 'yesterday' })).toEqual({
      field: 'reportAcknowledgement.at',
      code: 'invariant.invalid_date',
    })
  })

  it('takes a line’s structured dose only whole: amount above zero, a known unit, 1 to 24 takes', () => {
    const patientId = '00000000-0000-4000-8000-0000000000ad'
    const line = (dose: unknown) =>
      payloadInvariantViolation(
        change('Prescription', {
          patientId,
          lines: [{ label: 'Paracétamol 500 mg', dosage: '1 comprimé', dose }],
        }),
      )
    expect(line({ amount: 1, unit: 'unit', timesPerDay: 3 })).toBeNull()
    expect(line({ amount: 0.5, unit: 'mg', timesPerDay: 1 })).toBeNull()
    expect(line(undefined)).toBeNull()
    expect(line('1x3')).toEqual({ field: 'lines[0].dose', code: 'invariant.invalid_type' })
    expect(line({ amount: 0, unit: 'unit', timesPerDay: 3 })).toEqual({
      field: 'lines[0].dose.amount',
      code: 'invariant.out_of_range',
    })
    expect(line({ amount: 1, unit: 'drops', timesPerDay: 3 })).toEqual({
      field: 'lines[0].dose.unit',
      code: 'invariant.unknown_value',
    })
    expect(line({ amount: 1, unit: 'unit' })).toEqual({
      field: 'lines[0].dose.timesPerDay',
      code: 'invariant.invalid_type',
    })
    expect(line({ amount: 1, unit: 'unit', timesPerDay: 2.5 })).toEqual({
      field: 'lines[0].dose.timesPerDay',
      code: 'invariant.out_of_range',
    })
    expect(line({ amount: 1, unit: 'unit', timesPerDay: 25 })).toEqual({
      field: 'lines[0].dose.timesPerDay',
      code: 'invariant.out_of_range',
    })
  })

  it('refuses a blank as-needed reason', () => {
    const patientId = '00000000-0000-4000-8000-0000000000ae'
    expect(
      payloadInvariantViolation(
        change('Prescription', {
          patientId,
          lines: [
            { label: 'Paracétamol 500 mg', dosage: '1 comprimé', asNeeded: true, asNeededReason: ' ' },
          ],
        }),
      ),
    ).toEqual({ field: 'lines[0].asNeededReason', code: 'invariant.blank' })
  })

  it('refuses blank Attachment title and unknown ClinicalReport status', () => {
    const patientId = '00000000-0000-4000-8000-0000000000bb'
    expect(payloadInvariantViolation(change('Attachment', { patientId, title: '  ' }))).toEqual({
      field: 'title',
      code: 'invariant.blank',
    })
    expect(payloadInvariantViolation(change('ClinicalReport', { patientId, status: 'signed' }))).toEqual(
      { field: 'status', code: 'invariant.unknown_value' },
    )
    expect(
      payloadInvariantViolation(change('MedicalCertificate', { patientId, templateId: 'death' })),
    ).toEqual({ field: 'templateId', code: 'invariant.unknown_value' })
  })

  it('takes a letter’s purpose from its closed list, and refuses a blank recipient', () => {
    const patientId = '00000000-0000-4000-8000-0000000000bb'
    for (const purpose of ['consultation', 'referral', 'counter-referral']) {
      expect(payloadInvariantViolation(change('ClinicalReport', { patientId, purpose }))).toBeNull()
    }
    expect(
      payloadInvariantViolation(change('ClinicalReport', { patientId, purpose: 'transfer' })),
    ).toEqual({
      field: 'purpose',
      code: 'invariant.unknown_value',
    })
    expect(payloadInvariantViolation(change('ClinicalReport', { patientId, recipient: ' ' }))).toEqual({
      field: 'recipient',
      code: 'invariant.blank',
    })
  })

  it('takes a professional number as written, or null', () => {
    const number = (professionalNumber: unknown) =>
      payloadInvariantViolation(change('User', { professionalNumber }))
    expect(number('M-1234 / 07')).toBeNull()
    expect(number(null)).toBeNull()
    expect(number(' ')).toEqual({ field: 'professionalNumber', code: 'invariant.blank' })
    expect(number(1234)).toEqual({ field: 'professionalNumber', code: 'invariant.invalid_type' })
  })

  it('takes a User last day as a real calendar day or null, nothing else', () => {
    expect(payloadInvariantViolation(change('User', { accessEndsOn: '2026-12-31' }))).toBeNull()
    expect(payloadInvariantViolation(change('User', { accessEndsOn: null }))).toBeNull()
    expect(payloadInvariantViolation(change('User', { accessEndsOn: '2026-02-30' }))).toEqual({
      field: 'accessEndsOn',
      code: 'invariant.invalid_date',
    })
    expect(payloadInvariantViolation(change('User', { accessEndsOn: '2026-12-31T23:59:59Z' }))).toEqual({
      field: 'accessEndsOn',
      code: 'invariant.invalid_date',
    })
    expect(payloadInvariantViolation(change('User', { accessEndsOn: 20261231 }))).toEqual({
      field: 'accessEndsOn',
      code: 'invariant.invalid_type',
    })
  })

  it('refuses unknown User role and UserPolicy permission tokens', () => {
    expect(payloadInvariantViolation(change('User', { role: 'SuperAdmin' }))).toEqual({
      field: 'role',
      code: 'invariant.unknown_value',
    })
    expect(
      payloadInvariantViolation(change('UserPolicy', { grant: ['patient:read', 'god:mode'] })),
    ).toEqual({ field: 'grant[1]', code: 'invariant.unknown_value' })
    expect(
      payloadInvariantViolation(
        change('UserPolicy', {
          userId: '00000000-0000-4000-8000-0000000000cc',
          grant: ['patient:read'],
          revoke: ['clinical:read'],
        }),
      ),
    ).toBeNull()
  })

  it('refuses unknown Waitlist / ContactAttempt / FormResponse vocabularies', () => {
    const patientId = '00000000-0000-4000-8000-0000000000dd'
    expect(payloadInvariantViolation(change('WaitlistEntry', { patientId, status: 'queued' }))).toEqual({
      field: 'status',
      code: 'invariant.unknown_value',
    })
    expect(
      payloadInvariantViolation(change('ContactAttempt', { patientId, channel: 'carrier-pigeon' })),
    ).toEqual({ field: 'channel', code: 'invariant.unknown_value' })
    expect(
      payloadInvariantViolation(change('FormResponse', { patientId, status: 'submitted' })),
    ).toEqual({ field: 'status', code: 'invariant.unknown_value' })
    expect(payloadInvariantViolation(change('UncodedTerm', { patientId, state: 'approved' }))).toEqual({
      field: 'state',
      code: 'invariant.unknown_value',
    })
  })
})

describe('payloadInvariantViolation — billing / pharmacy journals', () => {
  it('refuses a zero payment amount', () => {
    expect(payloadInvariantViolation(change('Payment', { amountXof: 0 }))).toEqual({
      field: 'amountXof',
      code: 'invariant.out_of_range',
    })
  })

  it('refuses an unknown payment method', () => {
    expect(payloadInvariantViolation(change('Payment', { method: 'crypto' }))).toEqual({
      field: 'method',
      code: 'invariant.unknown_value',
    })
  })

  it('refuses a negative invoice line quantity', () => {
    expect(
      payloadInvariantViolation(
        change('Invoice', { lines: [{ label: 'Consult', unitPriceXof: 1000, quantity: 0 }] }),
      ),
    ).toEqual({ field: 'lines[0].quantity', code: 'invariant.out_of_range' })
  })

  it('refuses a zero stock-movement delta', () => {
    expect(payloadInvariantViolation(change('StockMovement', { delta: 0 }))).toEqual({
      field: 'delta',
      code: 'invariant.out_of_range',
    })
  })

  it('accepts a signed negative delta (a dispensation)', () => {
    expect(
      payloadInvariantViolation(change('StockMovement', { delta: -2, type: 'dispense' })),
    ).toBeNull()
  })

  it('accepts a field-wise invoice void when a motif rides with the status', () => {
    expect(
      payloadInvariantViolation(change('Invoice', { status: 'void', voidReason: 'Doublon' }, 'update')),
    ).toBeNull()
  })

  it('refuses a void without a motif — financial undo needs a reason', () => {
    expect(payloadInvariantViolation(change('Invoice', { status: 'void' }, 'update'))).toEqual({
      field: 'voidReason',
      code: 'invariant.blank',
    })
  })

  it('refuses a blank cash-closing station series', () => {
    expect(payloadInvariantViolation(change('CashClosing', { stationSeries: '  ' }))).toEqual({
      field: 'stationSeries',
      code: 'invariant.blank',
    })
  })

  it('refuses a malformed cash-closing business day', () => {
    expect(payloadInvariantViolation(change('CashClosing', { businessDate: '06-10-2026' }))).toEqual({
      field: 'businessDate',
      code: 'invariant.invalid_date',
    })
  })

  it('refuses a negative counted amount on a cash closing', () => {
    expect(
      payloadInvariantViolation(
        change('CashClosing', {
          counts: [{ method: 'cash', expectedXof: 1000, countedXof: -1 }],
        }),
      ),
    ).toEqual({ field: 'counts[0].countedXof', code: 'invariant.out_of_range' })
  })

  it('accepts a cash closing with a negative expected net (reversals exceed collections)', () => {
    expect(
      payloadInvariantViolation(
        change('CashClosing', {
          businessDate: '2026-10-06',
          stationSeries: 'P03',
          closedAt: '2026-10-06T18:00:00.000Z',
          counts: [{ method: 'cash', expectedXof: -500, countedXof: 0 }],
          varianceReason: 'Trop perçu annulé',
        }),
      ),
    ).toBeNull()
  })
})

describe('payloadInvariantViolation — prescription templates', () => {
  const template = {
    kind: 'PrescriptionTemplate',
    name: 'Paludisme simple, adulte',
    ownerId: '66666666-6666-4666-8666-666666666666',
    shared: true,
    active: true,
    lines: [
      { label: 'Artéméther-luméfantrine 20/120 mg', dosage: '4 cp matin et soir', durationDays: 3 },
    ],
  }

  it('accepts a named template whose lines read as a prescription’s', () => {
    expect(payloadInvariantViolation(change('PrescriptionTemplate', template))).toBeNull()
  })

  it('refuses a blank name, a line without a dosage, and a duration of no day', () => {
    expect(
      payloadInvariantViolation(change('PrescriptionTemplate', { ...template, name: ' ' })),
    ).toEqual({
      field: 'name',
      code: 'invariant.blank',
    })
    expect(
      payloadInvariantViolation(
        change('PrescriptionTemplate', { ...template, lines: [{ label: 'Paracétamol', dosage: '' }] }),
      ),
    ).toEqual({ field: 'lines[0].dosage', code: 'invariant.blank' })
    expect(
      payloadInvariantViolation(
        change('PrescriptionTemplate', {
          ...template,
          lines: [{ label: 'Paracétamol', dosage: '1 cp', durationDays: 0 }],
        }),
      ),
    ).toEqual({ field: 'lines[0].durationDays', code: 'invariant.out_of_range' })
  })
})

describe('payloadInvariantViolation — visit motives and agendas', () => {
  const motive = {
    kind: 'VisitMotive',
    label: 'General consultation',
    durationMinutes: 20,
    audience: 'public',
    sortOrder: 0,
    active: true,
  }

  it('accepts a motive the slot engine can place', () => {
    expect(payloadInvariantViolation(change('VisitMotive', motive))).toBeNull()
  })

  it('refuses a duration it cannot place: none, fractional, off the five-minute grid, past four hours', () => {
    for (const durationMinutes of [0, 12.5, 22, 245]) {
      expect(payloadInvariantViolation(change('VisitMotive', { ...motive, durationMinutes }))).toEqual({
        field: 'durationMinutes',
        code: 'invariant.out_of_range',
      })
    }
  })

  it('refuses an unknown audience and a blank label', () => {
    expect(
      payloadInvariantViolation(change('VisitMotive', { ...motive, audience: 'everyone' })),
    ).toEqual({
      field: 'audience',
      code: 'invariant.unknown_value',
    })
    expect(payloadInvariantViolation(change('VisitMotive', { ...motive, label: '  ' }))).toEqual({
      field: 'label',
      code: 'invariant.blank',
    })
  })

  const agenda = {
    kind: 'PractitionerAgenda',
    practitionerId: '66666666-6666-4666-8666-666666666666',
    onlineBookable: true,
    acceptsNewPatients: true,
    stepMinutes: 15,
    weekly: [{ weekday: 1, start: '08:00', end: '12:30' }],
  }

  it('accepts an agenda on a known grid with ranges that open before they close', () => {
    expect(payloadInvariantViolation(change('PractitionerAgenda', agenda))).toBeNull()
  })

  it('refuses an unknown grid step and a range that closes before it opens', () => {
    expect(
      payloadInvariantViolation(change('PractitionerAgenda', { ...agenda, stepMinutes: 7 })),
    ).toEqual({
      field: 'stepMinutes',
      code: 'invariant.out_of_range',
    })
    expect(
      payloadInvariantViolation(
        change('PractitionerAgenda', {
          ...agenda,
          weekly: [{ weekday: 1, start: '12:00', end: '08:00' }],
        }),
      ),
    ).toEqual({ field: 'weekly', code: 'invariant.invalid_type' })
  })
})
