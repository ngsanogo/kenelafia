# @kenelafia/web — the PWA

The Electronic Health Record itself: React + TypeScript, built by Vite, served by nginx in
production, no server rendering. Local storage is Dexie / IndexedDB — an encrypted cache and an
outbox that `SyncEngine` pushes to `apps/sync-api`. Local is a buffer, never the source of truth.

How the whole system fits together: [`ARCHITECTURE.md`](../../ARCHITECTURE.md). Commands for the
whole repository: [`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Layout (`src/`)

| Directory | What lives there |
| --- | --- |
| `app/` | Shell: `App.tsx` (path routing under `/pro/`), `runtime.ts` (boot), workspaces, build-mode gates, PWA update / install / persistence, the Tailwind entry stylesheet |
| `boot/` | First paint before React: reload-once on a failed chunk load, then a plain-DOM message |
| `auth/` | Login, TOTP sign-in step, key vault, session, read guard (permissions come from `packages/api-contract/src/rbac.ts`) |
| `patient/` | The patient pages — booking `/rdv/<siteId>`, a manage link `/r/<token>`, a facility's public page `/cabinet/<siteId>`, the directory `/annuaire`, the legal pack `/legal`…, the page for professionals `/professionnels`: their own entry (`patient.html`) and build (`vite.patient.config.ts`), with no local database and its own strings (`packages/i18n/src/patient/`) |
| `legal/` | Shared addresses of the public legal pack (`/legal` …), used by the patient pages and the clinical footer |
| `booking/` | The desk's side of online bookings: attaching one to a chart, and the page's address |
| `ecosystem/` | Person account: `/patient`, `/pro/compte` from the clinical app |
| `api/` | HTTP clients of the server outside the sync engine: `/api/v1/facility/*` and the operator console `/api/v1/platform/*` |
| `sms/` | Worklist recalls by text: the station names who is due; the server texts those who consent |
| `clinical/` | Clinical catalogs and programme forms (signed content pack); medical-certificate templates and seal |
| `repo/` | Repository layer over Dexie: atomic sealed writes, one file per aggregate; `repo/db/` holds the Dexie schema and the read-guard middleware |
| `sync/` | `SyncEngine`: HLC, push / pull, outbox, enrollment, attachments, audit push |
| `ui/` | All React: screens (`ui/screens/`), feature panels, module registry (`ui/modules/`), charts (`ui/charts/`) |
| `forms/` | JSON form engine (renderer, expressions, validation) |
| `fhir/` · `omop/` | Mappings to interop standards (FHIR resources, OMOP CDM research export) |
| `reports/` · `backup/` | Printable / signed outputs, local encrypted backup |
| `demo/` | Demo bootstrap — synthetic data only |
| `telemetry/` | Error reporting and counters without patient data, the one sanctioned console logger (`consoleSafe.ts`), the local durability bench |
| `test/` | Vitest setup; `test/sweeps/` holds the suites that walk the repository (console without patient data, i18n keys in use, error names, CSP hashes, E2E coverage…) |

Pure domain logic — entities, identity, rules, catalogs — lives in `@kenelafia/domain`, which has
no React, Dexie, HTTP or i18n. Turning a code into French text is presentation and stays here
(`ui/patient/patientLabels.ts`, `auth/userPolicyLabels.ts`…); programme data (forms, workflows)
stays in `clinical/catalog.ts` because it is signed pack content.

Module activation is data, not code: `@kenelafia/api-contract` (`modules.ts`: core and optional
modules) → `ui/modules/registry.tsx` (screen wiring) → `ui/modules/select.ts` (flags ∩ RBAC).
A site's entitlements decide which optional screens open; Settings do not shop for modules. One
module's code must not leak into the consultation path.

## Rules in this package

- **No hardcoded user-visible text.** Every string goes through `@/i18n` — see [Interface text](#interface-text).
- **Local write first, and atomic** (`src/repo/`): a record and its change-log entry commit in one
  IndexedDB transaction or not at all, so a power cut leaves the whole "before" or the whole "after".
  Sync metadata (UUID, HLC, `fieldMeta`, change-log) is captured on the first write.
- **Missing key fails closed.** When sealing is configured, a write without a session DEK throws
  `SealingRequiredError` unless the caller passes `{ allowCleartextWrites: true }` — for explicit
  benches only. Always hand a key to `makeRepositories`, in product and test code.
  `src/repo/sealedByDefault.test.ts` sweeps `src/`; it does **not** cover `scripts/`, where the CLI
  benches live.
- **Filter before hydrating**: never decrypt a batch only to filter it afterwards.
- **Fail-closed, never fail-open**: no `catch → null`, no `.filter(Boolean)` over decrypt results.
- **RBAC** lives in `src/auth/` (source of truth: `packages/api-contract`). A secretary and a
  doctor do not see the same things; research screens and exports carry no name or identifier, and
  re-identifying a pseudonym is its own permission.

## Interface text

`packages/i18n` holds every string the user reads. It is the only French in code: `fr.ts` is the
**source locale**, and its `Strings` type imposes its shape on every other bundle, so text added in
`fr.ts` without its translation breaks the build.

```ts
import { S } from '@/i18n'

<Button>{S.patient.save}</Button>
```

- `S` is computed **once**, at page load; `setUiLocale()` therefore reloads the application.
- Languages are embedded in the bundle, not downloaded, so switching works offline — and each
  language adds to the first download on a low-end device. The embedded locales are `LOCALE_IDS`
  (`packages/i18n/src/locale.ts`); adding one is adding a bundle.
- A fresh visitor's language: the facility default, then the deployment's `DEFAULT_LOCALE`
  (written into `window.__APP_CONFIG__` by `docker-entrypoint.d/40-app-config.sh`), then the
  build-time `VITE_DEFAULT_LOCALE`, then French.
- Clinical catalog labels (`frLabel` on analyses, tariffs…) are data, not interface text, and stay
  in French.

## UI

Tailwind + React Aria Components (accessible), Lucide icons, and hand-written SVG charts
(`ui/charts/`) — no chart library on a slow machine. Target: a clinician **seated** at a tablet, PC
or laptop, and low-end Android.

A component that renders a local read goes through `useLoadable` (`ui/common/useLoadable.ts`) and
shows a failure with `LoadErrorCard` (or `QueueBody` for worklists): `null` = loading, alert = the
read failed, `[]` = genuinely empty. Never hand-roll the try/catch: hand-rolled copies show a false
empty list during retries, or a previous patient's rows under the current one.
`ui/common/noHandRolledLoadError.test.ts` refuses them.

## Tests

| What you verify | Tool | Cost |
| --- | --- | --- |
| A rule, a calculation | Pure unit test | Milliseconds |
| A screen, a component | Component test (jsdom, opt-in per file) | About a second |
| A full journey | Playwright end-to-end | Minutes |

Tests sit next to their source (`*.test.ts(x)`). **Do not use end-to-end to verify a screen**: a
component test proves it in a second, while a journey costs minutes and fails for reasons unrelated
to the screen.

End-to-end specs live in `e2e/`, **one folder per bundle** — `e2e/demo/` and `e2e/enrollment/`,
each built with its own variables. A run targets one folder (`pnpm e2e e2e/demo`) or sets
`E2E_BUNDLE`; `playwright.config.ts` refuses a run that names none, since neither folder can pass
against the other's build. Specs and helpers are type-checked (`tsconfig.e2e.json`) and linted;
`pnpm build` uses `tsconfig.build.json`, so the image ships no e2e sources.

Take `test` and `expect` from [`e2e/fixtures.ts`](e2e/fixtures.ts), never from `@playwright/test`
(types are fine). Its automatic fixture fails a spec whose page violates the production
Content-Security-Policy, which `vite preview` serves; a spec that imports around it silently opts
out while still passing. `src/test/sweeps/e2eCoverage.test.ts` refuses that.

`pkill -f vite` also kills Vitest.

## Commands (from the repository root)

```bash
pnpm dev            # dev infrastructure (Docker) + API + this app, hot reload on :5173
pnpm dev:web        # this app alone, without the server
pnpm test           # every suite that needs no database, this package included
pnpm --filter @kenelafia/web test:watch
pnpm e2e:install    # once per machine: the pinned browser, into Playwright's own cache
pnpm e2e e2e/demo   # Playwright against a running demo stack
pnpm size:check     # bundle weight budget
```

## Dev server variables

Read by `vite.config.ts` from the environment of `pnpm dev` / `pnpm dev:web`:

| Variable | Effect | Unset |
| --- | --- | --- |
| `VITE_DEV_HOST` | Address the dev server and `vite preview` bind to — `0.0.0.0` to open the PWA from a phone on the same network | `127.0.0.1` (loopback only: the dev PWA holds synthetic patient records) |
| `VITE_HMR_HOST` | Host name hot reload connects back to, over `wss` on port 443 — for a dev server reached through an HTTPS reverse proxy | Plain hot reload on `:5173` |

`scripts/` holds the PWA's dev command-line tools (sync demo, content signing, icons); their
commands are listed in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#other-commands).
