import { fileURLToPath } from 'node:url'
import { apiContractSourcePath, omopCdmSourceDir, omopCdmSourcePath } from './sources.js'

const GUARDS = fileURLToPath(new URL('./guards.js', import.meta.url))

/**
 * Node Vitest preset for apps/sync-api and packages/*.
 * @param {import('vitest/config').ViteUserConfig} [overrides]
 */
export function createNodeVitestConfig(overrides = {}) {
  // Fast KDF under Vitest only. Production never sets this — product stays at 600k.
  // Set before any suite imports password/keyvault so the first hashPassword sees the fast cost.
  process.env.KENELAFIA_FAST_KDF ??= '1'

  const { resolve: resolveOverrides, test: testOverrides, ...rest } = overrides

  return {
    ...rest,
    resolve: {
      ...resolveOverrides,
      // Array form: string aliases are prefix-matched, so a bare
      // `@kenelafia/omop-cdm` → index.ts would turn `/archive` into
      // `index.ts/archive` (ENOTDIR). Regex entries are exact.
      alias: [
        { find: '@kenelafia/api-contract', replacement: apiContractSourcePath() },
        {
          find: /^@kenelafia\/omop-cdm\/(.+)$/,
          replacement: `${omopCdmSourceDir()}/$1.ts`,
        },
        { find: /^@kenelafia\/omop-cdm$/, replacement: omopCdmSourcePath() },
        ...Object.entries(resolveOverrides?.alias ?? {}).map(([find, replacement]) => ({
          find,
          replacement,
        })),
      ],
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
      // Vitest default = 5 s, calibrated for tests that do no crypto. Here EVERY entity write is
      // encrypted (AES-GCM) and accounts go through PBKDF2 600k, so a suite can turn red under
      // load without any code being at fault. 20 s, set once here rather than per file, covers
      // observed slowdowns (up to ~15×) while still letting a truly stuck test fail; a test that
      // really approaches 20 s should be investigated, not accommodated.
      // Files and tests in a random order on every run, the seed printed so a failure replays
      // (`--sequence.seed=<n>`): a test that only passes after another one is a broken test.
      sequence: { shuffle: true },
      testTimeout: 20_000,
      hookTimeout: 20_000,
      // In CI, also emit a JUnit file so the run can surface per-test results (e.g. a GitHub Actions
      // test-report step consuming the JUnit output). Path is relative to the package
      // running the suite; `test-results/` is gitignored repo-wide and declared
      // as a Turbo `test` output so a cache replay restores the report too.
      reporters: process.env.CI
        ? ['default', ['junit', { outputFile: 'test-results/junit.xml' }]]
        : ['default'],
      ...testOverrides,
      // Node's built-in Web Storage is off: without a backing file it only warns when a module
      // probes `localStorage`, and warnings are errors here (guards.js).
      execArgv: ['--no-webstorage', ...(testOverrides?.execArgv ?? [])],
      setupFiles: [GUARDS, ...[testOverrides?.setupFiles ?? []].flat()],
    },
  }
}
