import { afterEach, describe, expect, it } from 'vitest'
import { readOperatorLegal, readSupportContact, whatsappHref } from './appConfig'

describe('readOperatorLegal', () => {
  afterEach(() => {
    delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
  })

  it('returns empty strings when the deployment has not set legal identity', () => {
    expect(readOperatorLegal()).toEqual({
      publisherName: '',
      publisherAddress: '',
      publisherContact: '',
      hostingProvider: '',
      dpoContact: '',
    })
  })

  it('reads trimmed fields from window.__APP_CONFIG__.legal', () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      legal: {
        publisherName: '  Acme Santé  ',
        publisherAddress: '1 rue Exemple',
        publisherContact: 'dpo@example.invalid',
        hostingProvider: 'Hébergeur Démo',
        dpoContact: '  ',
      },
    }
    const identity = readOperatorLegal()
    expect(identity.publisherName).toBe('Acme Santé')
    expect(identity.publisherContact).toBe('dpo@example.invalid')
    expect(identity.dpoContact).toBe('')
  })

  it('ignores a non-object legal block', () => {
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = { legal: 'nope' }
    expect(readOperatorLegal().publisherName).toBe('')
  })
})

describe('readSupportContact', () => {
  afterEach(() => {
    delete (globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__
  })

  it('reads trimmed support fields, blank when the deployment set none', () => {
    expect(readSupportContact()).toEqual({ phone: '', email: '', whatsapp: '', hours: '' })
    ;(globalThis as { __APP_CONFIG__?: unknown }).__APP_CONFIG__ = {
      support: { phone: ' +223 00 20 00 00 ', email: 'aide@example.invalid', whatsapp: 7, hours: '' },
    }
    expect(readSupportContact()).toEqual({
      phone: '+223 00 20 00 00',
      email: 'aide@example.invalid',
      whatsapp: '',
      hours: '',
    })
  })
})

describe('whatsappHref', () => {
  it('keeps the digits a wa.me link expects, and refuses what is not a number', () => {
    expect(whatsappHref('+223 00 70 00 00')).toBe('https://wa.me/22300700000')
    expect(whatsappHref('—')).toBeNull()
  })
})
