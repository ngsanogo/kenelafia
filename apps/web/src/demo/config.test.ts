import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  demoToolsEnabled,
  isDemoBootstrapEnabled,
  isE2eEnrollmentBundle,
  allowsDraftClinicalContentBoot,
  clinicalSafetyDisabled,
  DEMO_CREDENTIALS,
  DEMO_PERSON_CREDENTIALS,
  DEMO_BOOTSTRAP_VERSION,
} from './config'

/**
 * Pins that demo tools open only on build-mode flags (dev / demo / e2e), never on write permission —
 * production must stay closed so synthetic patients never mix into a real facility.
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

/** Sets all three build-mode inputs the gate reads. */
function build({ dev, demo, e2e }: { dev: boolean; demo: string; e2e: string }) {
  vi.stubEnv('DEV', dev)
  vi.stubEnv('VITE_DEMO_BOOTSTRAP', demo)
  vi.stubEnv('VITE_E2E_ENROLLMENT', e2e)
}

describe('demonstration tools — the gate', () => {
  it('OPEN in development (`pnpm dev` fills a local site with the demo tools)', () => {
    build({ dev: true, demo: '', e2e: '' })
    expect(demoToolsEnabled()).toBe(true)
  })

  it('OPEN in the demo build (VITE_DEMO_BOOTSTRAP=true)', () => {
    build({ dev: false, demo: 'true', e2e: '' })
    expect(demoToolsEnabled()).toBe(true)
    expect(isDemoBootstrapEnabled()).toBe(true)
  })

  it('OPEN in the E2E build — Playwright drives it, nobody deploys it', () => {
    build({ dev: false, demo: '', e2e: 'true' })
    expect(demoToolsEnabled()).toBe(true)
    expect(isE2eEnrollmentBundle()).toBe(true)
    expect(allowsDraftClinicalContentBoot()).toBe(true)
    // E2E must not auto-bootstrap — specs enrol themselves.
    expect(isDemoBootstrapEnabled()).toBe(false)
  })

  it('CLOSED in production — no fake patients in a real record list', () => {
    build({ dev: false, demo: '', e2e: '' })
    expect(demoToolsEnabled()).toBe(false)
    expect(isDemoBootstrapEnabled()).toBe(false)
    expect(isE2eEnrollmentBundle()).toBe(false)
    expect(allowsDraftClinicalContentBoot()).toBe(false)
  })

  it('the full truth table: OPEN iff dev OR demo OR e2e — all 8 combinations', () => {
    for (const dev of [false, true]) {
      for (const demo of ['', 'true']) {
        for (const e2e of ['', 'true']) {
          build({ dev, demo, e2e })
          const expected = dev || demo === 'true' || e2e === 'true'
          expect(demoToolsEnabled(), `dev=${dev} demo=${demo} e2e=${e2e}`).toBe(expected)
        }
      }
    }
  })

  it('does NOT open on an approximate value of EITHER flag', () => {
    // Flags are text: only the literal 'true' opens (truthiness would treat 'false' as open).
    const NOT_TRUE = ['false', '1', 'yes', 'TRUE', '']
    for (const v of NOT_TRUE) {
      build({ dev: false, demo: v, e2e: '' })
      expect(demoToolsEnabled(), `VITE_DEMO_BOOTSTRAP=${JSON.stringify(v)}`).toBe(false)
      build({ dev: false, demo: '', e2e: v })
      expect(demoToolsEnabled(), `VITE_E2E_ENROLLMENT=${JSON.stringify(v)}`).toBe(false)
    }
  })

  it('hides unsigned clinical rules only when the build says so', () => {
    expect(clinicalSafetyDisabled()).toBe(false)
    vi.stubEnv('VITE_DISABLE_CLINICAL_SAFETY', 'true')
    expect(clinicalSafetyDisabled()).toBe(true)
    vi.stubEnv('VITE_DISABLE_CLINICAL_SAFETY', 'false')
    expect(clinicalSafetyDisabled()).toBe(false)
  })

  it('the demo password is NOT a production secret', () => {
    // Public on the demo screen; must never template a real account.
    expect(DEMO_CREDENTIALS.username).toBe('admin')
    expect(DEMO_CREDENTIALS.role).toBe('ItAdmin')
    expect(DEMO_PERSON_CREDENTIALS.login).toBe('aissata')
    expect(DEMO_PERSON_CREDENTIALS.password).toBe(DEMO_CREDENTIALS.password)
    expect(DEMO_BOOTSTRAP_VERSION).toBeGreaterThanOrEqual(11)
  })
})
