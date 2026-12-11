import { test as base, expect } from '@playwright/test'

/**
 * Every e2e spec runs under the PRODUCTION Content-Security-Policy and fails on a violation.
 *
 * `vite preview` sends the policy `docker-entrypoint.d/50-csp.sh` generates (see `vite.config.ts`),
 * and the container smokes get it from nginx. A browser does not throw on a CSP violation: it drops
 * the style or script and logs a console error, so a page can look almost right with its injected
 * style silently gone — or keep working in e2e and break behind nginx. This auto fixture turns that
 * console line into a failed test. Specs import `test`/`expect` from here, never from
 * `@playwright/test` directly (`src/test/sweeps/e2eCoverage.test.ts` refuses it).
 */
export const test = base.extend<{
  failOnCspViolation: void
  failOnExternalRequest: void
  keepSessionActive: void
}>({
  /**
   * No journey reaches outside this machine: the stack under test is local (a preview server or the
   * container stack on `*.localhost`), and a request to any other host is aborted and fails the
   * test. A font, a script or an API call that leaves the machine would be invisible on a workstation
   * with no internet, which is the product's ordinary condition.
   */
  failOnExternalRequest: [
    async ({ context }, use) => {
      const external: string[] = []
      await context.route(
        (url) => !/^(localhost|127\.0\.0\.1|\[::1\])$|\.localhost$/.test(url.hostname),
        async (route) => {
          external.push(route.request().url())
          await route.abort('blockedbyclient')
        },
      )
      await use()
      expect(external, 'the page requested a host outside this machine').toEqual([])
    },
    { auto: true },
  ],
  failOnCspViolation: [
    async ({ page }, use) => {
      const violations: string[] = []
      page.on('console', (message) => {
        if (/Content Security Policy/i.test(message.text())) violations.push(message.text())
      })
      await use()
      expect(violations, 'the page violated the production Content-Security-Policy').toEqual([])
    },
    { auto: true },
  ],
  /**
   * The workstation locks after five minutes without pointer / key / touch / wheel.
   * Enrollment journeys and axe sweeps routinely sit longer without those events; the lock then
   * steals the page and the next `getByRole('dialog')` is the unlock prompt. Keep the clock bumped
   * the way a seated clinician would — without switching the lock off in the product build.
   */
  keepSessionActive: [
    async ({ context }, use) => {
      await context.addInitScript(() => {
        const bump = () => window.dispatchEvent(new Event('pointerdown'))
        window.setInterval(bump, 60_000)
        bump()
      })
      await use()
    },
    { auto: true },
  ],
})

export { expect }
