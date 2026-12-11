import { defineConfig, devices } from '@playwright/test'

/**
 * One run, one bundle: `e2e/demo/` and `e2e/enrollment/` need different builds.
 * Bundle from `E2E_BUNDLE` or the folder named on the CLI; bare/mixed runs are refused.
 */
const BUNDLES = ['demo', 'enrollment'] as const
type Bundle = (typeof BUNDLES)[number]

function isBundle(v: string | undefined): v is Bundle {
  return (BUNDLES as readonly string[]).includes(v ?? '')
}

/** Folders named on the command line (`e2e/demo`, `./e2e/enrollment/x.spec.ts`…). */
function bundlesInArgv(argv: readonly string[]): Set<Bundle> {
  const named = new Set<Bundle>()
  for (const arg of argv) {
    const m = /(?:^|[/\\])e2e[/\\](demo|enrollment)(?:[/\\]|$)/.exec(arg)
    if (m && isBundle(m[1])) named.add(m[1])
  }
  return named
}

/**
 * Playwright test runner vs tools (knip, editor) that load this config — tools must see both folders.
 */
function loadedByTestRunner(argv: readonly string[]): boolean {
  return argv.slice(2).includes('test') && argv.some((a) => /[/\\]@?playwright[/\\]/.test(a))
}

/** Bundle for this run, or `null` when a tool reads the config. */
function resolveBundle(): Bundle | null {
  const fromEnv = process.env.E2E_BUNDLE
  if (fromEnv) {
    if (isBundle(fromEnv)) return fromEnv
    throw new Error(`E2E_BUNDLE="${fromEnv}" — expected one of: ${BUNDLES.join(', ')}.`)
  }
  if (!loadedByTestRunner(process.argv)) return null
  const named = bundlesInArgv(process.argv)
  if (named.size === 1) return [...named][0]
  throw new Error(
    named.size === 0
      ? 'Name the bundle this run targets: `pnpm e2e e2e/demo` or `pnpm e2e e2e/enrollment` ' +
          '(or set E2E_BUNDLE). Each folder needs its own build; a bare run would mix them.'
      : 'This command names both e2e/demo and e2e/enrollment. Each folder needs its own build: ' +
          'run them as two commands, each against its own bundle.',
  )
}

// Resolved once in the runner; workers inherit env (their argv is not the CLI).
const bundle = resolveBundle()
if (bundle) process.env.E2E_BUNDLE = bundle

const outputDir =
  process.env.PLAYWRIGHT_OUTPUT_DIR ?? (bundle ? `test-results/e2e-${bundle}` : 'test-results/e2e')

// No E2E_BASE_URL: Playwright builds and serves via `webServer` below.
// Distinct ports per bundle so matrix jobs can share host networking under `act`
// without racing on the same vite preview bind.
const PREVIEW_PORT = bundle === 'enrollment' ? 4174 : 4173
const externalBaseUrl = process.env.E2E_BASE_URL
const baseURL = externalBaseUrl ?? (bundle ? `http://127.0.0.1:${PREVIEW_PORT}` : undefined)

export default defineConfig({
  testDir: './e2e',
  outputDir,
  // Demo bootstrap can take tens of seconds; helpers reserve 300 s of this budget.
  timeout: 420_000,
  expect: { timeout: 60_000 },
  fullyParallel: false,
  // Against a facility API, one worker: logout bumps session_epoch and kills sibling JWTs.
  // Under `act`, the container still sees host CPU count; parallel Chromiums OOM/timeout.
  workers: process.env.E2E_REQUIRE_API === '1' || process.env.ACT ? 1 : undefined,
  retries: process.env.CI ? 1 : 0,
  // JUnit under per-bundle outputDir so parallel suites cannot wipe each other's file.
  reporter: process.env.CI
    ? [['list'], ['junit', { outputFile: `${outputDir}/junit.xml` }]]
    : [['list']],
  use: {
    baseURL,
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    // For HTTPS stacks with a self-signed cert; local demo router is plain HTTP.
    ignoreHTTPSErrors: true,
    // Fresh context → empty IndexedDB → enrollment (clean prod state).
    serviceWorkers: 'block',
  },
  webServer:
    bundle && !externalBaseUrl
      ? {
          // Cold machine: upstream packages + bundle build first.
          command: `pnpm run build:e2e:${bundle} && pnpm exec vite preview --outDir dist-e2e-${bundle} --host 127.0.0.1 --port ${PREVIEW_PORT} --strictPort`,
          url: `http://127.0.0.1:${PREVIEW_PORT}/`,
          timeout: 600_000,
          reuseExistingServer: false,
        }
      : undefined,
  // One bundle per run; tools reading the config see both folders.
  projects: (bundle ? [bundle] : BUNDLES).map((name) => ({
    name,
    testDir: `./e2e/${name}`,
    use: { ...devices['Desktop Chrome'] },
  })),
})
