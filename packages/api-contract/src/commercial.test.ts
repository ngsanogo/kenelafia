/** Commercial validators: each refusal names field and code (not a bare `ok: false`). */
import { describe, expect, it } from 'vitest'
import {
  hasControlCharacter,
  isLeadStatus,
  isPlanId,
  LEAD_HONEYPOT_FIELD,
  parseLeadRequest,
  subscriptionState,
  validateLeadStatusUpdate,
  validateNewPlan,
  validatePlanFields,
  validateSiteName,
  validateSiteSubscription,
} from './commercial.js'

function plan(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Centre de santé',
    tagline: 'Jusqu’à 10 soignants',
    currency: 'XOF',
    monthlyPrice: 45_000,
    yearlyPrice: 450_000,
    maxPractitioners: 10,
    smsPerMonth: 500,
    modules: ['record', 'pharmacy'],
    highlighted: true,
    sortOrder: 2,
    active: true,
    ...over,
  }
}

function lead(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    facilityName: 'Cabinet Horizon',
    contactName: 'Awa Diallo',
    phone: '+223 00 70 00 00',
    email: 'awa@example.org',
    city: 'Ségou',
    country: 'Mali',
    practitionerCount: 3,
    planId: 'cabinet',
    message: 'Nous voulons une démonstration.\nMardi matin si possible.',
    ...over,
  }
}

const rejection = (field: string, code: string) => ({ ok: false, errors: [{ field, code }] })

describe('plan fields', () => {
  it('accepts a complete plan and keeps every field as sent', () => {
    expect(validatePlanFields(plan())).toEqual({
      ok: true,
      value: {
        name: 'Centre de santé',
        tagline: 'Jusqu’à 10 soignants',
        currency: 'XOF',
        monthlyPrice: 45_000,
        yearlyPrice: 450_000,
        maxPractitioners: 10,
        smsPerMonth: 500,
        modules: ['record', 'pharmacy'],
        highlighted: true,
        sortOrder: 2,
        active: true,
      },
    })
  })

  it('fills what an operator may leave out: XOF, no yearly price, no limit, active, not highlighted', () => {
    const minimal = { name: ' Cabinet ', monthlyPrice: 0, smsPerMonth: 0, modules: ['agenda'] }
    expect(validatePlanFields(minimal)).toEqual({
      ok: true,
      value: {
        name: 'Cabinet',
        tagline: '',
        currency: 'XOF',
        monthlyPrice: 0,
        yearlyPrice: null,
        maxPractitioners: null,
        smsPerMonth: 0,
        modules: ['agenda'],
        highlighted: false,
        sortOrder: 0,
        active: true,
      },
    })
  })

  it('refuses a plan that includes no module', () => {
    expect(validatePlanFields(plan({ modules: [] }))).toEqual({
      ok: false,
      errors: [{ field: 'modules', code: 'validation.unknown_value' }],
    })
  })

  it('keeps an inactive plan inactive', () => {
    const r = validatePlanFields(plan({ active: false }))
    expect(r.ok && r.value.active).toBe(false)
  })

  it('lists the included modules once, in the matrix order, whatever order they were ticked in', () => {
    const r = validatePlanFields(
      plan({ modules: ['research', 'record', 'pharmacy', 'research', 'imaging'] }),
    )
    expect(r.ok && r.value.modules).toEqual(['record', 'pharmacy', 'imaging', 'research'])
  })

  it('refuses a derived or unknown module, and a clinical option without the dossier', () => {
    expect(validatePlanFields(plan({ modules: ['patients'] }))).toEqual(
      rejection('modules', 'validation.unknown_value'),
    )
    expect(validatePlanFields(plan({ modules: ['laboratory'] }))).toEqual(
      rejection('modules', 'validation.unknown_value'),
    )
    expect(validatePlanFields(plan({ modules: ['pharmacy'] }))).toEqual(
      rejection('modules', 'validation.unknown_value'),
    )
    expect(validatePlanFields(plan({ modules: 'pharmacy' }))).toEqual(
      rejection('modules', 'validation.invalid_type'),
    )
  })

  it('refuses a name that is blank, too long or carries a line break', () => {
    expect(validatePlanFields(plan({ name: '   ' }))).toEqual(rejection('name', 'validation.required'))
    expect(validatePlanFields(plan({ name: undefined }))).toEqual(
      rejection('name', 'validation.required'),
    )
    expect(validatePlanFields(plan({ name: 'x'.repeat(81) }))).toEqual(
      rejection('name', 'validation.max_length'),
    )
    expect(validatePlanFields(plan({ name: 'x'.repeat(80) })).ok).toBe(true)
    expect(validatePlanFields(plan({ name: 'Cabinet\nPlus' }))).toEqual(
      rejection('name', 'validation.invalid_format'),
    )
    expect(validatePlanFields(plan({ name: 12 }))).toEqual(rejection('name', 'validation.invalid_type'))
  })

  it('refuses a tagline over its length', () => {
    expect(validatePlanFields(plan({ tagline: 'x'.repeat(201) }))).toEqual(
      rejection('tagline', 'validation.max_length'),
    )
    expect(validatePlanFields(plan({ tagline: 'x'.repeat(200) })).ok).toBe(true)
  })

  it('refuses a currency that is not three capitals', () => {
    for (const bad of ['xof', 'FCFA', 'EU', 42]) {
      expect(validatePlanFields(plan({ currency: bad }))).toEqual(
        rejection('currency', 'validation.invalid_format'),
      )
    }
    expect(validatePlanFields(plan({ currency: 'EUR' })).ok).toBe(true)
  })

  it('takes prices as whole minor units between zero and the column range', () => {
    for (const bad of [-1, 12.5, '45000', null, 2_000_000_001]) {
      expect(validatePlanFields(plan({ monthlyPrice: bad }))).toEqual(
        rejection('monthlyPrice', 'validation.invalid_integer'),
      )
    }
    expect(validatePlanFields(plan({ monthlyPrice: 2_000_000_000 })).ok).toBe(true)
    for (const bad of [-1, 0.5, '1']) {
      expect(validatePlanFields(plan({ yearlyPrice: bad }))).toEqual(
        rejection('yearlyPrice', 'validation.invalid_integer'),
      )
    }
    const noYear = validatePlanFields(plan({ yearlyPrice: null }))
    expect(noYear.ok && noYear.value.yearlyPrice).toBe(null)
  })

  it('takes a practitioner limit of at least one, or none', () => {
    expect(validatePlanFields(plan({ maxPractitioners: 0 }))).toEqual(
      rejection('maxPractitioners', 'validation.invalid_integer'),
    )
    expect(validatePlanFields(plan({ maxPractitioners: 10_001 }))).toEqual(
      rejection('maxPractitioners', 'validation.invalid_integer'),
    )
    const one = validatePlanFields(plan({ maxPractitioners: 1 }))
    expect(one.ok && one.value.maxPractitioners).toBe(1)
    const unlimited = validatePlanFields(plan({ maxPractitioners: null }))
    expect(unlimited.ok && unlimited.value.maxPractitioners).toBe(null)
  })

  it('refuses a negative or fractional message allowance and a non-boolean flag', () => {
    expect(validatePlanFields(plan({ smsPerMonth: -5 }))).toEqual(
      rejection('smsPerMonth', 'validation.invalid_integer'),
    )
    expect(validatePlanFields(plan({ smsPerMonth: 1_000_001 }))).toEqual(
      rejection('smsPerMonth', 'validation.invalid_integer'),
    )
    expect(validatePlanFields(plan({ highlighted: 'yes' }))).toEqual(
      rejection('highlighted', 'validation.invalid_type'),
    )
    expect(validatePlanFields(plan({ active: 1 }))).toEqual(
      rejection('active', 'validation.invalid_type'),
    )
    expect(validatePlanFields(plan({ sortOrder: 1.5 }))).toEqual(
      rejection('sortOrder', 'validation.invalid_integer'),
    )
    expect(validatePlanFields(plan({ sortOrder: 10_001 }))).toEqual(
      rejection('sortOrder', 'validation.invalid_integer'),
    )
    expect(validatePlanFields(plan({ sortOrder: -10_000 })).ok).toBe(true)
  })

  it('refuses a body that is not an object', () => {
    for (const bad of [null, [], 'plan']) {
      expect(validatePlanFields(bad)).toEqual(rejection('body', 'validation.invalid_type'))
      expect(validateNewPlan(bad)).toEqual(rejection('body', 'validation.invalid_type'))
    }
  })
})

describe('a new plan', () => {
  it('carries the slug it keeps for life', () => {
    const r = validateNewPlan(plan({ id: 'centre-de-sante' }))
    expect(r.ok && r.value.id).toBe('centre-de-sante')
    expect(r.ok && r.value.monthlyPrice).toBe(45_000)
  })

  it('refuses an id that is not a lower-case slug of 2 to 40 characters', () => {
    for (const bad of ['C', 'Centre', '-cabinet', 'cab inet', 'x'.repeat(41), undefined]) {
      expect(validateNewPlan(plan({ id: bad }))).toEqual(rejection('id', 'validation.invalid_format'))
    }
    expect(isPlanId('ab')).toBe(true)
    expect(isPlanId('a'.repeat(40))).toBe(true)
  })

  it('passes on the first refused field', () => {
    expect(validateNewPlan(plan({ id: 'cabinet', monthlyPrice: -1 }))).toEqual(
      rejection('monthlyPrice', 'validation.invalid_integer'),
    )
  })
})

describe('a facility’s subscription', () => {
  const full = {
    planId: 'cabinet',
    trialEndsOn: '2026-11-30',
    paidUntil: '2027-10-31',
    billingContact: { name: ' Awa Diallo ', phone: '+223 00 70 00 00', email: 'compta@example.org' },
  }

  it('accepts a full contract and trims what was typed', () => {
    expect(validateSiteSubscription(full)).toEqual({
      ok: true,
      value: { ...full, billingContact: { ...full.billingContact, name: 'Awa Diallo' } },
    })
  })

  it('reads an empty body as no plan, no dates and no contact', () => {
    expect(validateSiteSubscription({})).toEqual({
      ok: true,
      value: {
        planId: null,
        trialEndsOn: null,
        paidUntil: null,
        billingContact: { name: '', phone: '', email: '' },
      },
    })
  })

  it('refuses a plan id, a date or a contact field it cannot store', () => {
    expect(validateSiteSubscription({ ...full, planId: 'Cabinet Plus' })).toEqual(
      rejection('planId', 'validation.invalid_format'),
    )
    expect(validateSiteSubscription({ ...full, trialEndsOn: '2026-02-30' })).toEqual(
      rejection('trialEndsOn', 'validation.invalid_format'),
    )
    expect(validateSiteSubscription({ ...full, paidUntil: '31/10/2027' })).toEqual(
      rejection('paidUntil', 'validation.invalid_format'),
    )
    expect(validateSiteSubscription({ ...full, billingContact: 'Awa' })).toEqual(
      rejection('billingContact', 'validation.invalid_type'),
    )
    expect(
      validateSiteSubscription({
        ...full,
        billingContact: { ...full.billingContact, phone: 'call me' },
      }),
    ).toEqual(rejection('billingContact.phone', 'validation.invalid_format'))
    expect(
      validateSiteSubscription({ ...full, billingContact: { ...full.billingContact, email: 'awa@' } }),
    ).toEqual(rejection('billingContact.email', 'validation.invalid_format'))
    expect(
      validateSiteSubscription({
        ...full,
        billingContact: { ...full.billingContact, name: 'x'.repeat(121) },
      }),
    ).toEqual(rejection('billingContact.name', 'validation.max_length'))
    expect(validateSiteSubscription(null)).toEqual(rejection('body', 'validation.invalid_type'))
  })
})

describe('a facility’s new name', () => {
  it('is trimmed, required and bounded', () => {
    expect(validateSiteName('  Clinique du Fleuve ')).toEqual({ ok: true, value: 'Clinique du Fleuve' })
    expect(validateSiteName('   ')).toEqual(rejection('name', 'validation.required'))
    expect(validateSiteName('x'.repeat(121))).toEqual(rejection('name', 'validation.max_length'))
    expect(validateSiteName('x'.repeat(120)).ok).toBe(true)
    expect(validateSiteName('Clinique\u0000')).toEqual(rejection('name', 'validation.invalid_format'))
  })
})

describe('a demo request', () => {
  it('accepts a complete request, its message over several lines', () => {
    expect(parseLeadRequest(lead())).toEqual({
      ok: true,
      trap: false,
      value: {
        facilityName: 'Cabinet Horizon',
        contactName: 'Awa Diallo',
        phone: '+223 00 70 00 00',
        email: 'awa@example.org',
        city: 'Ségou',
        country: 'Mali',
        practitionerCount: 3,
        planId: 'cabinet',
        message: 'Nous voulons une démonstration.\nMardi matin si possible.',
      },
    })
  })

  it('needs only the facility, a name, a phone number and a city', () => {
    const r = parseLeadRequest({
      facilityName: 'Cabinet Horizon',
      contactName: 'Awa Diallo',
      phone: '00700000',
      city: 'Ségou',
      planId: '',
    })
    expect(r).toEqual({
      ok: true,
      trap: false,
      value: {
        facilityName: 'Cabinet Horizon',
        contactName: 'Awa Diallo',
        phone: '00700000',
        email: '',
        city: 'Ségou',
        country: '',
        practitionerCount: null,
        planId: null,
        message: '',
      },
    })
  })

  it('names the first missing or malformed field', () => {
    expect(parseLeadRequest(lead({ facilityName: ' ' }))).toEqual(
      rejection('facilityName', 'validation.required'),
    )
    expect(parseLeadRequest(lead({ contactName: undefined }))).toEqual(
      rejection('contactName', 'validation.required'),
    )
    expect(parseLeadRequest(lead({ phone: '' }))).toEqual(rejection('phone', 'validation.required'))
    expect(parseLeadRequest(lead({ phone: 'abc12345' }))).toEqual(
      rejection('phone', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ phone: '+223 00 70 00 00 00 00 00' }))).toEqual(
      rejection('phone', 'validation.max_length'),
    )
    expect(parseLeadRequest(lead({ email: 'awa.example.org' }))).toEqual(
      rejection('email', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ email: 'awa@example.org' }))).toMatchObject({ ok: true })
    expect(parseLeadRequest(lead({ email: 'awa @example.org' }))).toEqual(
      rejection('email', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ email: 'awa@example' }))).toEqual(
      rejection('email', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ email: 'awa@example.' }))).toEqual(
      rejection('email', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ email: 'awa@@example.org' }))).toEqual(
      rejection('email', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ email: 'awa@\u00a0example.org' }))).toEqual(
      rejection('email', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ city: '' }))).toEqual(rejection('city', 'validation.required'))
    expect(parseLeadRequest(lead({ country: 'x'.repeat(81) }))).toEqual(
      rejection('country', 'validation.max_length'),
    )
    expect(parseLeadRequest(lead({ practitionerCount: 0 }))).toEqual(
      rejection('practitionerCount', 'validation.invalid_integer'),
    )
    expect(parseLeadRequest(lead({ practitionerCount: '3' }))).toEqual(
      rejection('practitionerCount', 'validation.invalid_integer'),
    )
    expect(parseLeadRequest(lead({ planId: 'Plan Or' }))).toEqual(
      rejection('planId', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ message: 'x'.repeat(1001) }))).toEqual(
      rejection('message', 'validation.max_length'),
    )
    expect(parseLeadRequest(lead({ message: 'bonjour\u0007' }))).toEqual(
      rejection('message', 'validation.invalid_format'),
    )
    expect(parseLeadRequest(lead({ facilityName: 'Cabinet\nHorizon' }))).toEqual(
      rejection('facilityName', 'validation.invalid_format'),
    )
    expect(parseLeadRequest([])).toEqual(rejection('body', 'validation.invalid_type'))
  })

  it('answers a filled trap field as a trap, whatever else the request holds', () => {
    expect(parseLeadRequest({ ...lead(), [LEAD_HONEYPOT_FIELD]: 'http://spam.example' })).toEqual({
      ok: true,
      trap: true,
    })
    expect(parseLeadRequest({ [LEAD_HONEYPOT_FIELD]: 'x' })).toEqual({ ok: true, trap: true })
    expect(parseLeadRequest({ ...lead(), [LEAD_HONEYPOT_FIELD]: '' })).toMatchObject({ trap: false })
  })
})

describe('a demo request’s status', () => {
  it('is one of four', () => {
    for (const status of ['new', 'contacted', 'converted', 'declined']) {
      expect(isLeadStatus(status)).toBe(true)
      expect(validateLeadStatusUpdate({ status })).toEqual({ ok: true, value: { status } })
    }
    expect(isLeadStatus('won')).toBe(false)
    expect(validateLeadStatusUpdate({ status: 'won' })).toEqual(
      rejection('status', 'validation.unknown_value'),
    )
    expect(validateLeadStatusUpdate('new')).toEqual(rejection('body', 'validation.invalid_type'))
  })
})

describe('control characters in typed text', () => {
  it('refuses C0 controls and DEL, and a line break or tab only outside free text', () => {
    expect(hasControlCharacter('Clinique du Fleuve')).toBe(false)
    expect(hasControlCharacter('Ségou – Mali ✓')).toBe(false)
    expect(hasControlCharacter('a\u0000b')).toBe(true)
    expect(hasControlCharacter('a\u001fb')).toBe(true)
    expect(hasControlCharacter('a\u007fb')).toBe(true)
    expect(hasControlCharacter('a\nb')).toBe(true)
    expect(hasControlCharacter('a\tb')).toBe(true)
    expect(hasControlCharacter('a\nb\tc', true)).toBe(false)
    expect(hasControlCharacter('a\rb', true)).toBe(true)
  })
})

describe('where a contract stands', () => {
  const today = '2026-10-14'
  const at = (trialEndsOn: string | null, paidUntil: string | null) =>
    subscriptionState({ trialEndsOn, paidUntil }, today)

  it('is paid through its last paid day, that day included', () => {
    expect(at(null, '2026-10-14')).toEqual({ kind: 'paid', until: '2026-10-14' })
    expect(at('2026-12-01', '2027-01-31')).toEqual({ kind: 'paid', until: '2027-01-31' })
  })

  it('is in trial through the trial’s last day when nothing is paid ahead', () => {
    expect(at('2026-10-14', null)).toEqual({ kind: 'trial', until: '2026-10-14' })
    expect(at('2026-11-30', '2026-09-30')).toEqual({ kind: 'trial', until: '2026-11-30' })
  })

  it('is overdue the day after the last paid day, and trial-ended after an unpaid trial', () => {
    expect(at(null, '2026-10-13')).toEqual({ kind: 'overdue', since: '2026-10-13' })
    expect(at('2026-09-01', '2026-10-13')).toEqual({ kind: 'overdue', since: '2026-10-13' })
    expect(at('2026-10-13', null)).toEqual({ kind: 'trial-ended', since: '2026-10-13' })
  })

  it('has no state without dates', () => {
    expect(at(null, null)).toEqual({ kind: 'none' })
  })
})
