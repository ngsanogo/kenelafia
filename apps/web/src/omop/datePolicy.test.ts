import { afterEach, describe, expect, it } from 'vitest'
import { ForbiddenError } from '@kenelafia/api-contract'
import {
  __setRealDatesExportEnabledForTests,
  assertRealDatesExportAllowed,
  isRealDatesExportEnabled,
  REAL_DATES_EXPORT_ENABLED,
} from './datePolicy'

afterEach(() => {
  __setRealDatesExportEnabledForTests(null)
})

describe('OMOP datePolicy', () => {
  it('real dates are disabled by default (feature flag)', () => {
    expect(REAL_DATES_EXPORT_ENABLED).toBe(false)
    expect(isRealDatesExportEnabled()).toBe(false)
    expect(() => assertRealDatesExportAllowed({ role: 'ItAdmin', permissionOverrides: null })).toThrow(
      /real-date export disabled/,
    )
  })

  it('flag enabled but permission missing → RBAC refusal', () => {
    __setRealDatesExportEnabledForTests(true)
    expect(() => assertRealDatesExportAllowed({ role: 'ItAdmin', permissionOverrides: null })).toThrow(
      ForbiddenError,
    )
  })
})
