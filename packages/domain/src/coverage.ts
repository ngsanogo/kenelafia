/**
 * Health coverage — SINGLE SOURCE OF TRUTH (SSOT) for coverage RULES.
 *
 * Coverage is structured data on the patient record that will drive billing. This module performs NO
 * financial calculation: it only defines the type catalog and the NORMALIZATION of form input into a
 * clean object. Display labels (type names, badge text, the detail line) are presentation and live in
 * the web app (`apps/web/src/ui/patient/coverageLabels.ts`).
 *
 * Assumed boundary: `ratePercent` is DECLARATIVE data. Copay / insurer share calculation (AMO 70–80%
 * rates) touches insurance law and requires legal review (spec §20.6) — it is NOT done here.
 */
import { toMajorUnits, toMinorUnits } from '@kenelafia/api-contract'
import type { CoverageType, PatientCoverage } from './entities'

/** Display order of types in the selector (self-pay first = most common default). */
export const COVERAGE_TYPES: readonly CoverageType[] = [
  'self-pay',
  'amo',
  'mutual',
  'program',
  'indigent',
  'other',
]

/** Types that carry INSURER details (payer, member id, rate, ceiling, third-party billing). */
const INSURANCE_TYPES: ReadonlySet<CoverageType> = new Set<CoverageType>(['amo', 'mutual', 'other'])

/** True if the coverage type implies an insurer (payer/rate/ceiling fields). */
export function isInsuranceCoverage(type: CoverageType): boolean {
  return INSURANCE_TYPES.has(type)
}

/** Raw form input: numbers arrive as strings, booleans as-is. */
export interface CoverageInput {
  type: CoverageType
  payer?: string
  memberId?: string
  category?: string
  ratePercent?: string
  /** In the currency's main unit, as typed. */
  ceiling?: string
  directBilling?: boolean
  validFrom?: string
  validTo?: string
  verified?: boolean
  notes?: string
}

/** Rebuilds form input from an existing coverage (edit mode). */
export function coverageInputFromPatient(
  coverage: PatientCoverage | undefined,
  currency: string,
): CoverageInput {
  if (!coverage) return { type: 'self-pay' }
  return {
    type: coverage.type,
    payer: coverage.payer ?? '',
    memberId: coverage.memberId ?? '',
    category: coverage.category ?? '',
    ratePercent: coverage.ratePercent != null ? String(coverage.ratePercent) : '',
    ceiling: coverage.ceilingXof != null ? String(toMajorUnits(coverage.ceilingXof, currency)) : '',
    directBilling: coverage.directBilling ?? false,
    validFrom: coverage.validFrom ?? '',
    validTo: coverage.validTo ?? '',
    verified: coverage.verified ?? false,
    notes: coverage.notes ?? '',
  }
}

function trimmed(s?: string): string | undefined {
  const v = s?.trim()
  if (!v) return undefined // empty/whitespace/absent string → undefined
  return v
}

/** Parses a 0–100 percentage; returns `undefined` if empty/out of bounds (never an out-of-range value). */
function parsePercent(s?: string): number | undefined {
  const v = trimmed(s)
  if (v === undefined) return undefined
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined
}

/** Reads an amount in smallest units; `undefined` if invalid, or finer than the currency's decimals. */
function parseAmount(s: string | undefined, currency: string): number | undefined {
  const v = trimmed(s)
  if (v === undefined) return undefined
  const written = Number(v.replace(/\s/g, '').replace(',', '.'))
  if (!Number.isFinite(written) || written < 0) return undefined
  const amount = toMinorUnits(written, currency)
  return toMajorUnits(amount, currency) === written ? amount : undefined
}

/**
 * Normalizes input into a CLEAN coverage (trimmed strings, bounded numbers, empty fields removed).
 * Returns `undefined` when coverage is empty/default (`self-pay` with no details): no need to store
 * implicit "self-pay" with no information.
 *
 * Robustness (anti-residual form state): each field is DROPPED under the SAME condition as its UI
 * display, so a value entered then hidden by a type change never survives silently. Insurer
 * (payer/id/category/rate/ceiling/third-party/verify/validity) → insurer types only; `notes` →
 * everything except `self-pay` (like the form Notes field).
 */
export function normalizeCoverage(input: CoverageInput, currency: string): PatientCoverage | undefined {
  const insurance = isInsuranceCoverage(input.type)
  const coverage: PatientCoverage = {
    type: input.type,
    payer: insurance ? trimmed(input.payer) : undefined,
    memberId: insurance ? trimmed(input.memberId) : undefined,
    category: insurance ? trimmed(input.category) : undefined,
    ratePercent: insurance ? parsePercent(input.ratePercent) : undefined,
    ceilingXof: insurance ? parseAmount(input.ceiling, currency) : undefined,
    directBilling: insurance && input.directBilling ? true : undefined,
    // Validity: INSURER concept (UI shows dates only in insurer block).
    validFrom: insurance ? trimmed(input.validFrom) : undefined,
    validTo: insurance ? trimmed(input.validTo) : undefined,
    verified: insurance && input.verified ? true : undefined,
    // Notes: available for every type EXCEPT "self-pay" (aligned with form Notes field).
    notes: input.type === 'self-pay' ? undefined : trimmed(input.notes),
  }
  // Remove `undefined` keys for a minimal object (stable, comparable, sync-friendly).
  const clean = Object.fromEntries(
    Object.entries(coverage).filter(([, v]) => v !== undefined),
  ) as unknown as PatientCoverage
  // Empty/default → nothing to store.
  const hasDetail = Object.keys(clean).some((k) => k !== 'type')
  if (clean.type === 'self-pay' && !hasDetail) return undefined
  return clean
}

/**
 * Coverage value to SEND on save, so a recorded insurer can be RESET to self-pay, not only changed.
 *
 * `normalizeCoverage` returns `undefined` for bare self-pay to keep records minimal — but `undefined`
 * is dropped from an update patch (`Repository.stripProtected`), so it would leave a stale insurer
 * behind, unerasable. When the record HELD an insurer and the form is reset to self-pay, send an
 * explicit minimal `{ type: 'self-pay' }` — a real clearing write, recorded and replicated like any
 * field. Same reasoning as `clearableText` for the flat fields. A record that had no insurer (or
 * already self-pay, the cleared state) sends `undefined`: nothing to re-assert.
 */
export function coverageForSave(
  input: CoverageInput,
  previous: PatientCoverage | undefined,
  currency: string,
): PatientCoverage | undefined {
  const next = normalizeCoverage(input, currency)
  if (next) return next
  return previous && previous.type !== 'self-pay' ? { type: 'self-pay' } : undefined
}
