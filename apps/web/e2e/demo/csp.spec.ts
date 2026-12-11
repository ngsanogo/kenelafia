import { test, expect } from '../fixtures'

/**
 * Without a real CSP header, the fixtures guard's "no violation" is vacuous. Asserts `style-src`
 * shape (same-origin + sha256 hashes), not exact hashes — those live in reactAriaCspHashes.
 */
test('the app is served under the production Content-Security-Policy', async ({ page }) => {
  const response = await page.goto('/')
  const csp = response?.headers()['content-security-policy'] ?? ''
  expect(csp, 'no Content-Security-Policy header on the app shell').not.toBe('')
  expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'")
  expect(csp).not.toContain('unsafe-inline')
  // Bare 'unsafe-eval' must stay out; the wasm-only token is required for Argon2id.
  expect(csp.replaceAll("'wasm-unsafe-eval'", '')).not.toContain("'unsafe-eval'")

  const styleSrc = /(?:^|;\s*)style-src ([^;]+)/.exec(csp)?.[1] ?? ''
  expect(styleSrc, 'the served policy has no style-src at all').not.toBe('')
  expect(
    styleSrc
      .trim()
      .split(/\s+/)
      .filter((source) => source !== "'self'" && !source.startsWith("'sha256-")),
    'style-src admits something other than same-origin files and pinned hashes',
  ).toEqual([])
})
