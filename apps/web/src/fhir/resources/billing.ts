import { toMajorUnits } from '@kenelafia/api-contract'
import { invoiceGrossXof } from '@kenelafia/domain/billing'
import type { Invoice, Patient } from '@kenelafia/domain/entities'
import { EXTENSION, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { FhirExtension, FhirResource } from './types'
import { meta, ref } from './common'

/**
 * Patient structured coverage → FHIR R4 `Coverage`, or `null` when the patient has none. We hold a
 * payer NAME, not an Organization record, so `payor` is emitted as a display-only reference (valid
 * R4). `ratePercent`/`ceilingXof` stay out — declarative, not adjudication.
 */
export function coverageToFhir(patient: Patient): FhirResource | null {
  const c = patient.coverage
  if (!c) return null
  const res: FhirResource = {
    resourceType: 'Coverage',
    id: `${patient.id}-coverage`,
    status: 'active',
    type: { coding: [{ system: CODE_SYSTEM.coverageType, code: c.type }], text: c.payer },
    beneficiary: ref('Patient', patient.id),
    // payor is required (1..*); a display-only reference carries the payer name we hold.
    payor: [c.payer ? { display: c.payer } : { display: c.type }],
  }
  if (c.memberId) res.subscriberId = c.memberId
  if (c.validFrom || c.validTo) {
    res.period = {
      ...(c.validFrom ? { start: c.validFrom } : {}),
      ...(c.validTo ? { end: c.validTo } : {}),
    }
  }
  return res
}

/**
 * Invoice → FHIR R4 `Invoice`. Amounts are in the currency's main unit; each frozen line becomes a `lineItem`
 * (price × quantity via a `base` price component). `void` maps to `cancelled`. The readable number
 * is the human identifier.
 */
export function invoiceToFhir(inv: Invoice): FhirResource {
  const ext: FhirExtension[] = [
    { url: EXTENSION.hlc, valueString: inv.updatedAtHlc },
    { url: EXTENSION.siteId, valueString: inv.siteId },
  ]
  if (inv.deletedAt) ext.push({ url: EXTENSION.tombstone, valueDateTime: inv.deletedAt })
  const money = (amount: number) => ({
    value: toMajorUnits(amount, inv.currency),
    currency: inv.currency,
  })
  const res: FhirResource = {
    resourceType: 'Invoice',
    id: inv.id,
    meta: meta(inv),
    extension: ext,
    identifier: [{ value: inv.readableId }],
    status: inv.status === 'void' ? 'cancelled' : 'issued',
    subject: ref('Patient', inv.patientId),
    date: inv.issuedAt,
    lineItem: inv.lines.map((l, i) => ({
      sequence: i + 1,
      chargeItemCodeableConcept: {
        coding: l.tariffCode ? [{ system: CODE_SYSTEM.billingCategory, code: l.category }] : undefined,
        text: l.label,
      },
      priceComponent: [
        {
          type: 'base',
          amount: money(l.unitPriceXof),
          factor: l.quantity,
        },
      ],
    })),
    totalGross: money(invoiceGrossXof(inv.lines)),
  }
  if (inv.status === 'void' && inv.voidReason) res.cancelledReason = inv.voidReason
  return res
}
