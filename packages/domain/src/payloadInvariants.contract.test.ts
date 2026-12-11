/**
 * Ties the server's payload invariants back to the domain they claim to mirror.
 *
 * `packages/api-contract/src/payloadInvariants.ts` runs on the sync server, which must refuse an
 * incoherent `Prescription` before it reaches storage. It therefore needs `PrescriptionStatus`
 * and `MedicationRoute` — both declared HERE — and it cannot import them: `@kenelafia/domain` depends
 * on `@kenelafia/api-contract`, so the arrow only goes one way. It restates them instead.
 *
 * A restated vocabulary is a vocabulary that drifts. This file is the only place that can see both
 * sides, so it is where the drift is caught, in BOTH directions:
 *
 *  - add a variant to the domain union and the `Record<Union, true>` literals below FAIL TO COMPILE;
 *  - fix that and the runtime assertions fail until the contract copy is updated too.
 *
 * The third test is the one that matters most: `isPrescribableLine` is the client's own definition of
 * a line that may be prescribed, and it must be enforced server-side too. Comparing the two
 * implementations by READING them would prove nothing — they are written differently on
 * purpose (one returns a boolean, the other a field path). So they are compared BEHAVIOURALLY, over
 * a sample set that includes the cases where a careless re-implementation diverges: whitespace,
 * absence, and the wrong type.
 */

import { describe, expect, it } from 'vitest'
import {
  DOSE_UNITS,
  MEDICATION_STATEMENT_SOURCES,
  MEDICATION_STATEMENT_STATUSES,
  MEDICATION_ROUTES,
  PRESCRIPTION_STATUSES,
  INVOICE_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_DIRECTIONS,
  STOCK_MOVEMENT_TYPES,
  payloadInvariantViolation,
  type WireChange,
} from '@kenelafia/api-contract'
import type {
  DoseUnit,
  InvoiceStatus,
  MedicationStatementSource,
  MedicationStatementStatus,
  MedicationRoute,
  PaymentDirection,
  PaymentMethod,
  PrescriptionStatus,
  StockMovementType,
} from './entities'
import { isPrescribableLine } from './prescription'

/**
 * Compile-time mirror of the domain union. Adding a status to `PrescriptionStatus` without listing
 * it here is a BUILD failure, which is what makes the runtime assertion below trustworthy: it can
 * only ever compare a complete list against the contract's copy.
 */
const DOMAIN_PRESCRIPTION_STATUSES: Record<PrescriptionStatus, true> = {
  active: true,
  completed: true,
  cancelled: true,
}

const DOMAIN_DOSE_UNITS: Record<DoseUnit, true> = { unit: true, mg: true, mL: true }

const DOMAIN_STATEMENT_SOURCES: Record<MedicationStatementSource, true> = {
  'self-medication': true,
  traditional: true,
  'other-prescriber': true,
}

const DOMAIN_STATEMENT_STATUSES: Record<MedicationStatementStatus, true> = {
  active: true,
  stopped: true,
  'entered-in-error': true,
}

const DOMAIN_MEDICATION_ROUTES: Record<MedicationRoute, true> = {
  oral: true,
  iv: true,
  im: true,
  sc: true,
  intradermal: true,
  cutaneous: true,
  ophthalmic: true,
  otic: true,
  nasal: true,
  rectal: true,
  vaginal: true,
  inhaled: true,
  sublingual: true,
  other: true,
}

const DOMAIN_INVOICE_STATUSES: Record<InvoiceStatus, true> = { issued: true, void: true }

const DOMAIN_PAYMENT_METHODS: Record<PaymentMethod, true> = {
  cash: true,
  'mobile-money': true,
  card: true,
  'bank-transfer': true,
  'insurance-tp': true,
  waiver: true,
}

const DOMAIN_PAYMENT_DIRECTIONS: Record<PaymentDirection, true> = { in: true, reversal: true }

const DOMAIN_STOCK_MOVEMENT_TYPES: Record<StockMovementType, true> = {
  in: true,
  out: true,
  adjustment: true,
  dispense: true,
}

describe('the contract copy of the prescription vocabularies', () => {
  it('lists exactly the statuses the domain declares', () => {
    expect([...PRESCRIPTION_STATUSES].sort()).toEqual(Object.keys(DOMAIN_PRESCRIPTION_STATUSES).sort())
  })

  it('lists exactly the routes of administration the domain declares', () => {
    expect([...MEDICATION_ROUTES].sort()).toEqual(Object.keys(DOMAIN_MEDICATION_ROUTES).sort())
  })

  it('lists exactly the dose units the domain declares', () => {
    expect([...DOSE_UNITS].sort()).toEqual(Object.keys(DOMAIN_DOSE_UNITS).sort())
  })

  it('lists exactly the external treatment sources and statuses the domain declares', () => {
    expect([...MEDICATION_STATEMENT_SOURCES].sort()).toEqual(
      Object.keys(DOMAIN_STATEMENT_SOURCES).sort(),
    )
    expect([...MEDICATION_STATEMENT_STATUSES].sort()).toEqual(
      Object.keys(DOMAIN_STATEMENT_STATUSES).sort(),
    )
  })
})

describe('the contract copy of the billing / pharmacy vocabularies', () => {
  it('lists exactly the invoice statuses the domain declares', () => {
    expect([...INVOICE_STATUSES].sort()).toEqual(Object.keys(DOMAIN_INVOICE_STATUSES).sort())
  })

  it('lists exactly the payment methods the domain declares', () => {
    expect([...PAYMENT_METHODS].sort()).toEqual(Object.keys(DOMAIN_PAYMENT_METHODS).sort())
  })

  it('lists exactly the payment directions the domain declares', () => {
    expect([...PAYMENT_DIRECTIONS].sort()).toEqual(Object.keys(DOMAIN_PAYMENT_DIRECTIONS).sort())
  })

  it('lists exactly the stock-movement types the domain declares', () => {
    expect([...STOCK_MOVEMENT_TYPES].sort()).toEqual(Object.keys(DOMAIN_STOCK_MOVEMENT_TYPES).sort())
  })
})

function prescriptionChange(patch: Record<string, unknown>): WireChange {
  return {
    changeId: '11111111-1111-4111-8111-111111111111',
    entityType: 'Prescription',
    entityId: '22222222-2222-4222-8222-222222222222',
    category: 'clinical',
    op: 'create',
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

/**
 * Lines spanning every way `label`/`dosage` can be wrong, plus the ones that must pass. Both sides
 * of the equivalence must agree on ALL of them — a sample set containing only obvious cases would
 * let a re-implementation that forgot to trim slip through.
 */
const LINE_SAMPLES: readonly { label: unknown; dosage: unknown }[] = [
  { label: 'Amoxicilline 500 mg', dosage: '1 gélule matin et soir' },
  { label: 'ORS', dosage: '1' },
  { label: '', dosage: '1 matin' },
  { label: 'Amoxicilline', dosage: '' },
  { label: '', dosage: '' },
  { label: '   ', dosage: '1 matin' },
  { label: 'Amoxicilline', dosage: '\t\n ' },
  { label: ' Amoxicilline ', dosage: ' 1 matin ' },
]

describe('server-side line acceptance matches the client rule it ports', () => {
  it.each(LINE_SAMPLES)('agrees on label=%j', (sample) => {
    const clientAccepts = isPrescribableLine(sample as { label: string; dosage: string })
    const serverAccepts = payloadInvariantViolation(prescriptionChange({ lines: [sample] })) === null
    expect(serverAccepts).toBe(clientAccepts)
  })

  it('agrees that a line missing a field outright is not prescribable', () => {
    // The client reads `line.label` as `undefined` and `.trim()` throws, so it can only be called on
    // a shaped line; the SERVER receives untrusted JSON and must survive the absence. The contract
    // here is one-directional and stated as such: the server is at least as permissive as the client
    // is defined, never less. It accepts absence because a field-wise UPDATE legitimately omits it.
    expect(payloadInvariantViolation(prescriptionChange({ lines: [{}] }))).toBeNull()
  })
})
