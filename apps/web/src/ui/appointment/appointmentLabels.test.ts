import { describe, expect, it } from 'vitest'
import { S } from '@/i18n'
import { APPOINTMENT_TYPES } from '@kenelafia/domain/appointmentType'
import { appointmentStatusLabel, appointmentTypeLabel } from './appointmentLabels'

describe('appointment type labels (moved from @kenelafia/domain)', () => {
  it('every catalog id resolves past the raw-id fallback to a non-empty i18n label', () => {
    // Parity oracle across the package boundary: the catalog lives in @kenelafia/domain, the label
    // map here. Adding a type to the catalog without a label makes the fallback echo the id — red.
    for (const t of APPOINTMENT_TYPES) {
      expect(appointmentTypeLabel(t.id).trim(), `${t.id} label non-empty`).not.toBe('')
      expect(appointmentTypeLabel(t.id), `${t.id} resolves past the id fallback`).not.toBe(t.id)
    }
  })

  it('appointmentTypeLabel: i18n label, else the raw id, else empty', () => {
    expect(appointmentTypeLabel('follow-up')).toBe(S.appointmentType.followUp)
    // A legacy/future id still shows SOMETHING rather than vanishing from the card.
    expect(appointmentTypeLabel('legacy-code')).toBe('legacy-code')
    expect(appointmentTypeLabel(undefined)).toBe('')
    expect(appointmentTypeLabel('')).toBe('')
  })
})

describe('appointment status labels', () => {
  it('every lifecycle status resolves to real text; unknown codes fall back to the raw code', () => {
    for (const status of ['booked', 'checked-in', 'completed', 'cancelled', 'no-show']) {
      expect(appointmentStatusLabel(status).trim()).not.toBe('')
      expect(appointmentStatusLabel(status)).not.toBe(status)
    }
    expect(appointmentStatusLabel('legacy-status')).toBe('legacy-status')
  })
})
