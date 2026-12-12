import { assertPermissionForContext, type PersonRights } from '@kenelafia/api-contract'

/**
 * OMOP date export policy — SSOT.
 * `deidentified` is the product default; `real` stays closed until legal review AND the flag is on.
 */

/** Product feature flag — stays `false` until explicit legal review. */
export const REAL_DATES_EXPORT_ENABLED = false

let testOverride: boolean | null = null

/** Tests only — do not use in production. */
export function __setRealDatesExportEnabledForTests(value: boolean | null): void {
  testOverride = value
}

export function isRealDatesExportEnabled(): boolean {
  return testOverride ?? REAL_DATES_EXPORT_ENABLED
}

/** Throws if real-date export is not allowed (flag + dedicated permission). */
export function assertRealDatesExportAllowed(rights: PersonRights): void {
  if (!isRealDatesExportEnabled()) {
    throw new Error('OMOP real-date export disabled: legal review and explicit activation required.')
  }
  assertPermissionForContext(rights, 'research:export-real-dates')
}
