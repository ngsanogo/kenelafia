import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  allowLocalWorkspaceManagement,
  firstSignInDoor,
  requiresPlatformProvisioning,
} from './platformRouting'

/**
 * Build-mode gates for platform provisioning. These two functions must agree: a build allowed to
 * enrol a workstation with no platform key cannot then demand one to sign in to it. The rule:
 * production talks to the server and forbids local workspace management; every non-production
 * build does the opposite.
 */

afterEach(() => {
  vi.unstubAllEnvs()
})

function build({ demo, e2e, facility = '' }: { demo: string; e2e: string; facility?: string }) {
  vi.stubEnv('VITE_DEMO_BOOTSTRAP', demo)
  vi.stubEnv('VITE_E2E_ENROLLMENT', e2e)
  vi.stubEnv('VITE_DEMO_FACILITY_ID', facility)
}

describe('platform provisioning — the build-mode gates', () => {
  it('PRODUCTION: platform provisioning, no local workspace management', () => {
    build({ demo: '', e2e: '' })
    expect(requiresPlatformProvisioning()).toBe(true)
    expect(allowLocalWorkspaceManagement()).toBe(false)
  })

  it('DEMO bundle: local bootstrap, no installation key', () => {
    build({ demo: 'true', e2e: '' })
    expect(requiresPlatformProvisioning()).toBe(false)
    expect(allowLocalWorkspaceManagement()).toBe(true)
  })

  it('E2E bundle: local bootstrap, no installation key — same as demo', () => {
    build({ demo: '', e2e: 'true' })
    expect(requiresPlatformProvisioning()).toBe(false)
    expect(allowLocalWorkspaceManagement()).toBe(true)
  })

  it('DEMO bundle with a server facility: signs in and opens establishments like production', () => {
    build({ demo: 'true', e2e: '', facility: 'demo-cdb' })
    expect(requiresPlatformProvisioning()).toBe(true)
    expect(allowLocalWorkspaceManagement()).toBe(false)
  })

  it('the two gates NEVER disagree, in any of the builds', () => {
    // The invariant, stated once: you may manage workspaces locally IFF no platform key is required.
    // Anything else is the dead end above — enrol locally, then be unable to sign in.
    for (const demo of ['', 'true']) {
      for (const e2e of ['', 'true']) {
        for (const facility of ['', 'demo-cdb']) {
          build({ demo, e2e, facility })
          expect(
            allowLocalWorkspaceManagement(),
            `demo=${demo} e2e=${e2e} facility=${facility}: gates disagree`,
          ).toBe(!requiresPlatformProvisioning())
        }
      }
    }
  })

  it('does NOT relax on an approximate flag value', () => {
    // Both arrive from the build as text: only 'true' counts. Reading `'false'` as truthy here would
    // silently drop the production facility-login path on a production build.
    for (const v of ['false', '1', 'yes', 'TRUE', '']) {
      build({ demo: v, e2e: '' })
      expect(requiresPlatformProvisioning(), `VITE_DEMO_BOOTSTRAP=${JSON.stringify(v)}`).toBe(true)
      build({ demo: '', e2e: v })
      expect(requiresPlatformProvisioning(), `VITE_E2E_ENROLLMENT=${JSON.stringify(v)}`).toBe(true)
    }
  })
})

describe('the first sign-in door of an establishment', () => {
  it('signs in to any establishment by its identifier and password in production', () => {
    build({ demo: '', e2e: '' })
    expect(firstSignInDoor('kenelafia-ws-new')).toBe('facility-login')
  })

  it('prepares the demo practice, and signs in to any other establishment, in a demo with a server', () => {
    build({ demo: 'true', e2e: '', facility: 'demo-cdb' })
    expect(firstSignInDoor('kenelafia-demo-cdb')).toBe('demo-preparing')
    expect(firstSignInDoor('kenelafia-ws-new')).toBe('facility-login')
  })

  it('enrols a new establishment locally where the build manages establishments itself', () => {
    build({ demo: '', e2e: 'true' })
    expect(firstSignInDoor('kenelafia-ws-new')).toBe('local-enrollment')
    build({ demo: 'true', e2e: '' })
    expect(firstSignInDoor('kenelafia-demo-cdb')).toBe('demo-preparing')
    expect(firstSignInDoor('kenelafia-ws-new')).toBe('local-enrollment')
  })
})
