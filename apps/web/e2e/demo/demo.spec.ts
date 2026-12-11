import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type {
  CreateSiteResponse,
  EnrollResponse,
  PlatformLoginResponse,
  SyncStatusResponse,
} from '@kenelafia/api-contract'
import { test, expect } from '../fixtures'
import { fr } from '@kenelafia/i18n/fr'
import { openDemoFacility, openWorkspaceNav, waitForDemoPatientList } from '../helpers'
import { authenticatorCode } from '../totp'

test.describe.configure({ mode: 'serial' })

/**
 * Demo bundle on screen: Record, Billing and Calendar are populated after facility open.
 * Served with VITE_DEMO_BOOTSTRAP=true (`build:e2e:demo`); set E2E_BASE_URL for the Docker stack.
 */

test('demo facility → Record, Billing and Calendar are populated on screen', async ({ page }) => {
  await openDemoFacility(page)

  await openWorkspaceNav(page, fr.nav.patients)
  await expect(page.getByText(/Konaté/).first()).toBeVisible()
  await expect(page.getByText(/Diallo/).first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/patients.png', fullPage: true })

  // Cash-queue badge becomes part of the accessible name.
  await openWorkspaceNav(page, new RegExp(`^${fr.nav.billing}`))
  await expect(page.getByRole('button', { name: /Nouvelle facture/ })).toBeVisible()
  await expect(page.getByText(/F-\d{2}-(P\d{2,}|X[0-9A-F]{4})-\d{4}/).first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/facturation.png', fullPage: true })

  await page
    .getByRole('heading', { name: /Factures récentes/ })
    .locator('..')
    .getByRole('button', { name: /Facture n° F-\d{2}-(P\d{2,}|X[0-9A-F]{4})-\d{4}/ })
    .first()
    .click()
  await expect(page.getByRole('button', { name: /Imprimer le reçu/ })).toBeVisible()

  await openWorkspaceNav(page, fr.nav.agenda)
  await expect(page.getByText(/Filtrer par praticien/)).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/agenda.png', fullPage: true })
})

/**
 * Installation-key enrol over HTTP (production door): device reaches PostgreSQL; bearer alone
 * opens no clinical data (`personSessionScope.ts`). Demo browser path cannot mint a device token
 * under NODE_ENV=production.
 */
test('a workstation enrolled with its installation key reaches PostgreSQL, and its bearer alone opens no clinical data', async ({
  request,
}) => {
  const appBase = process.env.E2E_BASE_URL ?? 'http://demo.kenelafia.localhost'
  const health = await request.get(`${appBase}/api/v1/health`).catch(() => null)
  const body = (await health?.json().catch(() => null)) as { status?: string; db?: string } | null
  // Preview serves HTML on any path — require parsed JSON. Liveness is `db`, not `status`
  // (deployment may be `degraded` while the API is up). E2E_REQUIRE_API=1 fails instead of skip.
  const apiMissing = body?.db !== 'up'
  const apiHint = `no sync-api behind ${appBase} (got ${body === null ? 'non-JSON' : JSON.stringify(body)}) — run \`pnpm smoke demo\` or \`pnpm demo\``
  if (process.env.E2E_REQUIRE_API === '1') {
    expect(apiMissing, apiHint).toBe(false)
  } else {
    test.skip(apiMissing, apiHint)
  }

  // The operator's first sign-in enrols an authenticator: no password-only door, here as in
  // production. A stack whose operator already enrolled has no secret left to give.
  const login = await request.post(`${appBase}/api/v1/platform/login`, {
    data: demoOperatorCredentials(),
  })
  const challenge = (await login.json()) as { code?: string; mfaTicket?: string; totpSecret?: string }
  const usedHint = `the operator of ${appBase} already enrolled a second factor: start from fresh volumes (\`pnpm demo:clean\`)`
  if (process.env.E2E_REQUIRE_API !== '1') test.skip(challenge.code === 'auth.mfa_required', usedHint)
  expect(challenge.code, usedHint).toBe('auth.mfa_enrollment_required')
  const signedIn = await request.post(`${appBase}/api/v1/platform/mfa/complete`, {
    data: { ticket: challenge.mfaTicket, code: authenticatorCode(challenge.totpSecret ?? '') },
  })
  expect(signedIn.status(), 'the platform operator could not enrol and sign in').toBe(200)
  const { token: operatorToken } = (await signedIn.json()) as PlatformLoginResponse

  // Own facility so other runs cannot satisfy assertions; bootstrap usernames are globally unique.
  const suffix = randomUUID().slice(0, 8)
  const created = await request.post(`${appBase}/api/v1/platform/sites`, {
    headers: { Authorization: `Bearer ${operatorToken}` },
    data: {
      name: `E2E practice ${suffix}`,
      codePrefix: 'EEE',
      timeZone: 'Africa/Bamako',
      bootstrapAdmin: {
        name: 'E2E Administrator',
        username: `e2e-admin-${suffix}`,
        password: `E2e-${randomUUID()}`,
      },
    },
  })
  expect(created.status(), 'the operator could not provision a facility').toBe(201)
  const { site, installationKey } = (await created.json()) as CreateSiteResponse

  const deviceId = randomUUID()
  const enrolled = await request.post(`${appBase}/api/v1/enroll`, {
    headers: { 'X-Site-Enroll-Token': installationKey },
    data: {
      siteId: site.siteId,
      siteName: site.name,
      codePrefix: site.codePrefix,
      deviceId,
      deviceLabel: 'E2E workstation',
    },
  })
  expect(enrolled.status(), 'the installation key did not enroll the workstation').toBe(200)
  const { token } = (await enrolled.json()) as EnrollResponse
  const bearer = { Authorization: `Bearer ${token}` }

  const status = await request.get(`${appBase}/api/v1/sync/status`, { headers: bearer })
  expect(status.status(), 'the device token was refused').toBe(200)
  expect(((await status.json()) as SyncStatusResponse).siteId).toBe(site.siteId)

  // Fail-closed: device bearer alone must not push or read clinical data.
  const hlc = `${Date.now().toString().padStart(15, '0')}:00001:e2e`
  const observationId = randomUUID()
  const pushed = await request.post(`${appBase}/api/v1/sync/push`, {
    headers: bearer,
    data: {
      siteId: site.siteId,
      deviceId,
      changes: [
        {
          changeId: randomUUID(),
          entityType: 'Observation',
          entityId: observationId,
          category: 'clinical',
          op: 'create',
          version: 1,
          baseVersion: null,
          hlc,
          deviceId,
          siteId: site.siteId,
          authorId: deviceId,
          wallClock: new Date().toISOString(),
          changedFields: ['code'],
          patch: {
            id: observationId,
            kind: 'Observation',
            siteId: site.siteId,
            version: 1,
            updatedAtHlc: hlc,
            deletedAt: null,
            del: 0,
            code: 'weight',
            value: 60,
          },
        },
      ],
    },
  })
  expect(pushed.status(), 'a device bearer alone pushed a clinical change').toBe(401)
  expect(((await pushed.json()) as { code?: string }).code).toBe('auth.person_session_required')

  const read = await request.get(`${appBase}/api/v1/sync/entities/Observation`, { headers: bearer })
  expect(read.status(), 'a device bearer alone read clinical data').toBe(401)
})

test('a demo record opens with its clinical context (ongoing pregnancy)', async ({ page }) => {
  await openDemoFacility(page)
  await waitForDemoPatientList(page)

  await page
    .getByText(/Konaté/)
    .first()
    .click()
  await expect(page.getByText(/Konaté/).first()).toBeVisible()
  await expect(page.getByText('Grossesse en cours').first()).toBeVisible()
  await page.screenshot({ path: 'e2e/screenshots/dossier-konate.png', fullPage: true })
})

/** Platform operator from `.env.demo` (public demo secrets) so credentials stay in one place. */
function demoOperatorCredentials(): { username: string; password: string } {
  const env = readFileSync(new URL('../../../../.env.demo', import.meta.url), 'utf8')
  const value = (name: string): string => {
    const found = new RegExp(`^${name}=(.+)$`, 'm').exec(env)?.[1]?.trim()
    if (!found) throw new Error(`.env.demo sets no ${name}`)
    return found
  }
  return {
    username: value('PLATFORM_OPERATOR_USERNAME'),
    password: value('PLATFORM_OPERATOR_PASSWORD'),
  }
}
