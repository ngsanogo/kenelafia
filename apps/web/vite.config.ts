/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import { coverageConfigDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { build as viteBuild } from 'vite'
import path from 'node:path'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { resolveBundleVersion } from './src/app/resolveBundleVersion.ts'
import { ALIASES, ENV_DIR } from './vite.shared.ts'

const repoRoot = path.resolve(import.meta.dirname, '../..')

/**
 * Bundle version, injected at build time. This is an ESSENTIAL telemetry dimension — without it,
 * "crashes went down" is uninterpretable, and we cannot answer "did my fix actually work?". Mirrors
 * `apps/sync-api/src/version.ts`: CI/`APP_VERSION` stamp → nearest `v*` git tag → root
 * `package.json` (the tag is the SemVer record; the release pull request sets `package.json` to the
 * same version before the tag exists, and the release refuses any other).
 */
function nearestReleaseTag(): string | null {
  try {
    return execFileSync('git', ['describe', '--tags', '--match', 'v*', '--abbrev=0'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return null
  }
}

const rootVersion = (
  JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string }
).version
const appVersion = resolveBundleVersion({
  stamped: process.env['APP_VERSION'],
  gitTag: nearestReleaseTag(),
  packageVersion: rootVersion,
})
/**
 * `vite preview` sends the PRODUCTION Content-Security-Policy.
 *
 * The e2e suites (playwright.config.ts) drive the built bundle through `vite preview`, which sent
 * no CSP at all — so a component that injected a `<style>` element, a `style="…"` attribute or an
 * inline script would pass every e2e run and break only behind nginx. The policy is not restated
 * here: it is read from the very script the production image runs at start
 * (`docker-entrypoint.d/50-csp.sh`), so the two cannot drift. `e2e/fixtures.ts` then fails any spec
 * whose page reports a violation. Preview only: `vite dev` injects its own inline styles for HMR.
 */
function productionCsp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'kenelafia-csp-'))
  try {
    const file = path.join(dir, 'csp.conf')
    execFileSync('sh', [path.join(import.meta.dirname, 'docker-entrypoint.d/50-csp.sh')], {
      // No object-store origin: the preview has no storage behind it, exactly like the e2e runs.
      env: { ...process.env, CSP_FILE: file, S3_PUBLIC_ENDPOINT: '' },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    const match = /add_header Content-Security-Policy "([^"]+)" always;/.exec(readFileSync(file, 'utf8'))
    if (!match) throw new Error('50-csp.sh did not emit a Content-Security-Policy header.')
    return match[1]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * `/` (public home), `/rdv/<siteId>` (booking), `/r/<token>`,
 * `/cabinet/<siteId>`, `/annuaire`, `/legal`… and `/professionnels` are the
 * patient pages (`patient.html`), and so is `/compte`, which redirects to `/patient`
 * (production nginx; Vite via patient.html). The clinical PWA is under `/pro/` (path routes);
 * `/patient`, the person account as patients reach it, is the same document.
 */
function isPatientPath(url: string): boolean {
  const path = url.split('?')[0] ?? ''
  if (path === '/' || path === '') return true
  return /^\/(?:rdv|r|cabinet|annuaire|legal|compte|professionnels)(?:\/|$)/.test(path)
}

/** SPA fallback for every clinical path; real files under `/pro/` keep their extension. */
function isClinicalSpaPath(path: string): boolean {
  if (path === '/pro' || path === '/pro/' || path === '/patient' || path === '/patient/') return true
  return path.startsWith('/pro/') && !/\.\w+$/.test(path)
}

function patientPages(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    if (!req.url) return next()
    const path = req.url.split('?')[0] ?? ''
    if (isClinicalSpaPath(path)) {
      req.url = '/index.html'
      return next()
    }
    if (isPatientPath(req.url)) req.url = '/patient.html'
    next()
  }
  return {
    name: 'kenelafia:patient-pages',
    configureServer(server) {
      server.middlewares.use(rewrite)
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite)
    },
  }
}

/**
 * Same-origin blank map tiles for Vite. Production nginx relays `/map-tiles/` to OpenStreetMap
 * when the operator sets `MAP_TILE_USER_AGENT`; here a 1×1 PNG keeps Leaflet, the CSP and the e2e
 * "no external host" guard green without leaving the machine.
 */
function blankMapTiles(): Plugin {
  const tile = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const serve = (
    req: { url?: string },
    res: { setHeader: (k: string, v: string) => void; end: (b: Buffer) => void },
    next: () => void,
  ) => {
    const path = req.url?.split('?')[0] ?? ''
    if (!/^\/map-tiles\/\d+\/\d+\/\d+\.png$/.test(path)) return next()
    res.setHeader('Content-Type', 'image/png')
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.end(tile)
  }
  return {
    name: 'kenelafia:blank-map-tiles',
    configureServer(server) {
      server.middlewares.use(serve)
    },
    configurePreviewServer(server) {
      server.middlewares.use(serve)
    },
  }
}

/**
 * Every production build also builds the patient page, into the same directory, once the clinical
 * app's files are written — so each `vite build` call site (the image, the e2e previews, the weight
 * budget) ships both pages without knowing there are two builds.
 */
function patientBuild(): Plugin {
  let outDir = ''
  let mode = 'production'
  return {
    name: 'kenelafia:patient-build',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir
      mode = config.mode
    },
    async closeBundle() {
      await viteBuild({
        configFile: path.resolve(import.meta.dirname, 'vite.patient.config.ts'),
        mode,
        logLevel: 'warn',
        build: { outDir, emptyOutDir: false },
      })
    },
  }
}

function previewWithProductionCsp(): Plugin {
  return {
    name: 'kenelafia:preview-production-csp',
    configurePreviewServer(server) {
      const csp = productionCsp()
      server.middlewares.use((_req, res, next) => {
        res.setHeader('Content-Security-Policy', csp)
        next()
      })
    },
  }
}

// Online-first PWA + offline resilience: precached app shell; automatic sync to PostgreSQL.
export default defineConfig({
  // SSOT for environment variables: `.env` at the monorepo ROOT (VITE_*).
  envDir: ENV_DIR,
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  plugins: [
    react(),
    tailwindcss(),
    previewWithProductionCsp(),
    blankMapTiles(),
    patientPages(),
    patientBuild(),
    VitePWA({
      registerType: 'prompt', // never reload unexpectedly in the middle of a consultation
      injectRegister: false, // registration happens through useRegisterSW (PwaUpdater)
      // Clinical PWA only: patient pages at `/` and `/legal` must not be controlled clients.
      scope: '/pro/',
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,png,ico,woff2}'],
        // `config.js` carries the per-deployment runtime config and is regenerated at container
        // start: precaching it would freeze one deployment's default onto every other. Always network.
        // Clinical catalogue chunks (see build.rollupOptions) load on first use and are cached at
        // runtime — keeping them out of the install-time precache is what restores §6 headroom
        // without deleting clinical data from the product.
        // The patient page is not part of the clinical app a workstation installs.
        globIgnores: ['config.js', '**/clinical/**', 'patient.html', 'assets/patient-*'],
        // Workbox defaults `directoryIndex` to `"index.html"`, so a navigation to `/` would match
        // the precached clinical shell BEFORE `navigateFallbackDenylist` runs.
        directoryIndex: null,
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.includes('/assets/clinical/'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'clinical-data',
              expiration: {
                maxEntries: 12,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
            },
          },
        ],
        navigateFallback: 'index.html',
        // Public home and patient doors must not fall back to the clinical shell.
        navigateFallbackDenylist: [
          /^\/$/,
          /^\/\?/,
          /^\/(?:rdv|r|cabinet|annuaire|legal|professionnels)(?:\/|$|\?)/,
        ],
        cleanupOutdatedCaches: true,
      },
      manifest: {
        name: 'Kéné Lafia — Electronic Health Record',
        short_name: 'Kéné Lafia',
        description: 'Electronic health record for ambulatory consultation.',
        lang: 'en',
        dir: 'ltr',
        // Stable `id` → the install identity is decoupled from `start_url` (which carries ?source=pwa);
        // otherwise a change to start_url would break "already installed" detection.
        // Clinical PWA under `/pro/`; `/` is the patient home.
        id: '/pro',
        start_url: '/pro/?source=pwa',
        scope: '/pro/',
        display: 'standalone',
        display_override: ['window-controls-overlay', 'standalone'],
        background_color: '#F7F7F4',
        theme_color: '#0C7A68',
        categories: ['medical', 'health'],
        icons: [
          // Raster PNGs (reliable installability on iOS/Android) plus a scalable SVG as a complement.
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
        ],
      },
      devOptions: { enabled: true, type: 'module' },
    }),
  ],
  resolve: { alias: ALIASES },
  // Targeted split for HEAVY clinical catalogue modules only. A blanket `vendor-react`
  // manualChunk merges react-aria back into the entry, so it is rejected in favor of this.
  // These files are data tables; isolating them under `assets/clinical/` lets the service
  // worker skip them at install time (see workbox.globIgnores) while CacheFirst keeps
  // offline after the first visit to a screen that needs them.
  build: {
    // The e2e bundles build into their own folder (`build:e2e:*`) so they never clobber `dist`.
    outDir: process.env['VITE_BUILD_OUT_DIR'] || 'dist',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const clinicalData = [
            '/clinical/diagnosisCatalogGeneral',
            '/clinical/cpnContent',
            '/clinical/historyCatalog',
            // Thin clinical/ shims still resolve; heavy tables live under packages/domain/src/reference.
            '/reference/posologyCatalog',
            '/reference/drugInteractions',
            '/reference/allergyCatalog',
            '/reference/pregnancyContraindications',
            '/reference/vaccineCatalog',
            '/domain/prescriptionCatalog',
            '/demo/demoSeed',
          ]
          if (clinicalData.some((p) => id.includes(p))) return 'clinical-data'
          return undefined
        },
        chunkFileNames(info) {
          if (info.name === 'clinical-data') return 'assets/clinical/[name]-[hash].js'
          return 'assets/[name]-[hash].js'
        },
      },
    },
  },
  // NB: do not add a `vendor-react` manualChunk — see comment above.
  // We scope the dependency scanner to the app's real entry point: without this it crawls the whole
  // repository and pollutes startup.
  optimizeDeps: { entries: ['index.html', 'patient.html'] },
  server: {
    // Loopback by default: `host: true` would expose the dev PWA (seeded with synthetic patient
    // records) on every address the host answers on, including any private network it is attached
    // to; the demo and production stacks serve the BUILT bundle through Traefik, never this dev
    // server. Set VITE_DEV_HOST=0.0.0.0 for the one case that still wants it: opening the PWA on a
    // phone on the same network.
    host: process.env.VITE_DEV_HOST ?? '127.0.0.1',
    port: 5173,
    // Fail closed if the port is taken: a silently picked next free port would make e2e wait
    // loops curl the wrong process (or nothing) and look green until Playwright catches it.
    strictPort: true,
    // Local hosts behind Traefik or an HTTPS dev proxy (docker-compose.yml, profile local).
    allowedHosts: ['kenelafia.localhost', '.kenelafia.localhost'],
    // HMR over Traefik HTTPS (short domain); without VITE_HMR_HOST → classic reload on :5173.
    hmr: process.env.VITE_HMR_HOST
      ? {
          host: process.env.VITE_HMR_HOST,
          clientPort: 443,
          protocol: 'wss',
        }
      : undefined,
  },
  // Preview port is overridden by CLI (`--port 4173`); strictPort still matters so a
  // busy port refuses instead of silently shifting (same false-green class as server).
  preview: {
    // Same reasoning as `server.host` above; CI passes `--host 127.0.0.1` explicitly.
    host: process.env.VITE_DEV_HOST ?? '127.0.0.1',
    port: 4173,
    strictPort: true,
  },
  test: {
    // Node environment by default (fast); UI RENDERING tests declare
    // `// @vitest-environment jsdom` at the top of the file (see *.test.tsx).
    environment: 'node',
    // The monorepo's guards first: no external network, warnings are errors.
    setupFiles: ['@kenelafia/config/vitest/guards', './src/test/setup.ts'],
    // Node's built-in Web Storage is off: without a backing file it only warns when a module probes
    // `localStorage`; jsdom brings its own.
    execArgv: ['--no-webstorage'],
    include: ['src/**/*.test.{ts,tsx}'],
    // Files and tests in a random order on every run, the seed printed so a failure replays
    // (`--sequence.seed=<n>`): a test that only passes after another one is a broken test.
    sequence: { shuffle: true },
    // Same values and reasons as `packages/config/vitest/node.js`. Duplicated here because this
    // package does not use the shared preset: its test config lives in `vite.config.ts` (a single
    // Vite config for both build and tests), so without this the 5 s default would apply instead.
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Same CI JUnit reporter as the preset, duplicated for the same reason as the timeouts above.
    // The file NAME is a variable because this package has two test tasks (`test` and `test:demo`)
    // that Turbo runs concurrently: both writing `test-results/junit.xml` would race, and the
    // survivor's report would under-state what ran.
    reporters: process.env.CI
      ? ['default', ['junit', { outputFile: process.env.VITEST_JUNIT_FILE ?? 'test-results/junit.xml' }]]
      : ['default'],
    // Coverage floors extend the ratchet to apps/web, on the default `test` script
    // (`--coverage --exclude='**/src/demo/**'`) — the only pass those files get, instead of running
    // once bare and once instrumented. The crypto-heavy demo suites are the complement: `test:demo`
    // runs them UNINSTRUMENTED, because v8 coverage over PBKDF2/AES pushes them past their CI
    // timeout budget. `src/demo/**` is demo scaffolding, not production logic, so it stays out of
    // the denominator too. Floors are a ratchet from the last measured run, rounded down — never a
    // target.
    coverage: {
      provider: 'v8',
      exclude: [...coverageConfigDefaults.exclude, 'src/demo/**', 'e2e/**'],
      thresholds: {
        statements: 73,
        branches: 64,
        functions: 69,
        lines: 75,
      },
    },
  },
})
