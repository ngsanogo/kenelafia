import { describe, expect, it } from 'vitest'
import {
  isIntegrationEventCursor,
  isWebhookDeliveryError,
  isWebhookEventKind,
  WEBHOOK_DELIVERY_ERRORS,
} from './integrations.js'
import { PROBLEMS } from './problems.js'

describe('isWebhookEventKind', () => {
  it('accepts the frozen list only', () => {
    expect(isWebhookEventKind('booking.created')).toBe(true)
    expect(isWebhookEventKind('break_glass.opened')).toBe(true)
    expect(isWebhookEventKind('patient.named')).toBe(false)
    expect(isWebhookEventKind('toString')).toBe(false)
  })
})

describe('isIntegrationEventCursor', () => {
  it('accepts a decimal BIGINT and the start marker', () => {
    expect(isIntegrationEventCursor('0')).toBe(true)
    expect(isIntegrationEventCursor('42')).toBe(true)
    expect(isIntegrationEventCursor('9223372036854775807')).toBe(true)
  })

  it('refuses what PostgreSQL would choke on or read differently', () => {
    for (const bad of ['', '-1', '01', '1.5', '1e3', ' 1', '9223372036854775808', 'abc', '0x10']) {
      expect(isIntegrationEventCursor(bad), bad).toBe(false)
    }
    expect(isIntegrationEventCursor(1)).toBe(false)
    expect(isIntegrationEventCursor(undefined)).toBe(false)
  })
})

describe('webhook delivery errors', () => {
  it('recognises exactly the closed list', () => {
    for (const code of WEBHOOK_DELIVERY_ERRORS) expect(isWebhookDeliveryError(code)).toBe(true)
    expect(isWebhookDeliveryError('ssl')).toBe(false)
  })
})

describe('integrations problem codes', () => {
  it('names an unknown API key separately from an unknown webhook', () => {
    expect(PROBLEMS['integrations.key_not_found'].status).toBe(404)
    expect(PROBLEMS['integrations.webhook_not_found'].status).toBe(404)
  })
})
