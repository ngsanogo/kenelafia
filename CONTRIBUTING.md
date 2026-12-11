# Contributing

How to work on the code: install, run, test, commit, release. What the product is: the
[README](README.md). How it is built: [ARCHITECTURE.md](ARCHITECTURE.md).

## Licence of contributions

The project is released under the [MIT License](LICENSE). By opening a pull request you agree that
your contribution is published under that same licence. You keep the copyright on what you wrote:
nothing is assigned to anyone, and there is no contributor licence agreement to sign. Only send work
you have the right to contribute, and say so in the pull request when part of it comes from
elsewhere, with its licence (`licenses.policy.json` says what a dependency may carry; [NOTICE](NOTICE)
says what terminology content the tree holds and under which terms).

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting and proposing

- A bug: an issue with the steps, what you expected and what happened, on synthetic data only.
  Never paste anything about a real patient, a real person or a real installation.
- A change in behaviour, a new screen or a new dependency: an issue first, so the idea is agreed
  before the work. A typo or an obvious fix can go straight to a pull request.
- A security weakness: never in an issue; privately, as [SECURITY.md](SECURITY.md) says.
- A question: [SUPPORT.md](SUPPORT.md).

## Review

A maintainer reviews every pull request; there is no promised delay. A pull request is ready when
its checks are green, its title is a Conventional Commit, and what it changes is tested and
documented in the same pull request. Medical logic, a change of the wire contract, of the database
schema or of a security control gets the closest reading, and may be refused for staying out of
scope rather than for being wrong.

## Prerequisites

- **[mise](https://mise.jdx.dev)**, at least the `min_version` in `mise.toml`. It is the only tool
  you install yourself: `mise install` reads `mise.toml` and installs Node, pnpm, ShellCheck,
  actionlint, hadolint and gitleaks at the exact versions CI runs, checked against `mise.lock`.
- **Docker** with Compose v2 (any free-software engine).

Every version is exact, everywhere: `.nvmrc`, `engines`, the `FROM node:` lines and every
dependency spec; move the Node pins together. `pnpm-workspace.yaml` (where every pnpm setting
lives) sets `engineStrict`, so `pnpm install` refuses a wrong Node rather than failing later.

## Start

```bash
mise install      # Node, pnpm, ShellCheck, hadolint, actionlint, gitleaks
pnpm bootstrap    # dependencies, git hooks, .env from .env.example if missing
pnpm dev          # PostgreSQL + RustFS in Docker, API and PWA native with hot reload
```

PWA: http://localhost:5173 · API: http://localhost:3100/api/v1/health

The script is `bootstrap`, not `setup`: `pnpm setup` is a pnpm built-in and would run instead.

| Need                                   | Command        | URL                           |
| -------------------------------------- | -------------- | ----------------------------- |
| Code (default)                         | `pnpm dev`     | http://localhost:5173         |
| See the product as it ships            | `pnpm demo`    | http://demo.kenelafia.localhost |
| PWA alone, no server                   | `pnpm dev:web` | http://localhost:5173         |
| API alone                              | `pnpm dev:api` | http://localhost:3100         |

**The demo** is `docker-compose.yml`, the production file, with `--profile local` (a loopback
Traefik) and `.env.demo` (local build, `.localhost`, synthetic data). The root
`http://demo.kenelafia.localhost/` is the patient home (search by specialty and city). The clinical
app is at `http://demo.kenelafia.localhost/pro/` ("Professionnel" on the home). Sign in as
`admin` or as `medecin`, `sagefemme`, `infirmier`, `secretaire`, `caissier`, all with the password
`DemoClinic2024!`; `stagiaire` is a temporary account whose access ends five days after the demo is
set up (Settings › Users shows the day, and she is told when she signs in —
`apps/web/e2e/demo/access-end.spec.ts`). Patient account (`/pro/compte`): `aissata` / same password (Konaté’s chart and
appointments). `pnpm demo:clean` then `pnpm demo` starts over. The demo is the product: same UI as
production, with exhaustive synthetic usage already seeded and one shared password. The
directory lists the demo cabinet and a fictional showcase of facilities, every one bookable
(`apps/sync-api/src/demo/demoShowcase.ts`), mostly in Bamako with a few in Abidjan, Dakar and
Ouagadougou; the home offers the cities the directory lists. On `/annuaire`, switch to **Carte** to
see results on a map and search the visible area. The demo relays no OpenStreetMap tile, so the
markers sit on an empty background: OpenStreetMap's tile policy asks a relay to name whoever runs
it, which is `MAP_TILE_USER_AGENT` (`.env.prod.example`).

`pnpm dev` (compose project `kenelafia`, ports 5433, 9000, 9001) and `pnpm demo` (project
`kenelafia-demo`, port 80) can run side by side. `pnpm demo` and `pnpm smoke` both bind port 80:
run one of them at a time.

## Database and object storage

```bash
pnpm db:up       # PostgreSQL (:5433) and RustFS (:9000, console :9001)
pnpm db:down     # stop them; volumes are kept
pnpm db:status   # which checkout owns the stack, and container health
```

`pnpm dev` runs `db:up` itself. The dev API uses the database `kenelafia`; the sync-api suites give
each test file a throwaway database cloned from a migrated template, every name ending in `_test`
and derived from `TEST_DATABASE_URL` (default `kenelafia_test`) — a name that does not end in
`_test` is refused, so a suite can never touch the dev database.

Attachments sync to RustFS when `.env` sets the `S3_*` variables and `VITE_OBJECT_STORAGE=true`;
otherwise they stay on the workstation.

## Compose files

| File                           | What it is                                                                                     | Command                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------- | --------------------------- |
| `docker-compose.dev.yml`       | Dev infrastructure only: PostgreSQL and RustFS                                                 | `pnpm dev`, `pnpm db:up`    |
| `docker-compose.yml`           | The product stack                                                                              | `pnpm demo`; the operator's deploy |
| `analytics/docker-compose.yml` | Data-engineering tooling run against the dev database ([analytics/README.md](analytics/README.md)) | `pnpm analytics:*`          |

A new service goes into `docker-compose.yml`; there is no second product stack. Installing a host,
generating `.env.prod` (never by hand), deploying and copying backups off site are the operator's,
outside this repository; `.env.prod.example` documents every variable the stack reads.

## Quality gate

| When              | What runs                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `git commit`      | lint-staged (Oxlint and Prettier on the staged files), commitlint                                  |
| `git push`        | `pnpm check`: lint, format, the compose hardening and routing guards, dead code (knip), typecheck, non-DB Vitest, the `scripts/` node:test suites |
| CI (`ci.yml`)     | the same, plus the demo seed suites, the production build and its weight budget, the database suites, Playwright e2e and the visual baselines, ShellCheck, hadolint, actionlint, zizmor and the licence policy |
| CI (`security.yml`) | gitleaks, Semgrep, Trivy (dependencies and configuration), `pnpm audit`, and dependency review on a pull request |
| CI (`commits.yml`) | the pull request's title and every commit it brings, through commitlint                         |

Lint and format run at the root over the whole repository (`pnpm lint:fix`, `pnpm format`). The
rest goes through Turborepo (`turbo.json`).

## Tests

```bash
pnpm test            # every workspace except sync-api — no database needed
pnpm test:server     # the sync-api suites; starts PostgreSQL itself
pnpm test:demo       # the crypto-heavy demo seed suites
pnpm test:scripts    # node:test suites of scripts/ and infra/
pnpm test:watch      # web suites in watch mode
```

How to write a test that proves something: [docs/testing.md](docs/testing.md).

**End-to-end.** One folder per bundle under `apps/web/e2e/`; a spec joins its suite by being saved
there. Playwright builds the folder's bundle and serves it with `vite preview` itself
(`apps/web/playwright.config.ts`).

```bash
pnpm e2e:install          # once per machine: the pinned browser
pnpm e2e e2e/demo         # demo bundle (VITE_DEMO_BOOTSTRAP=true)
pnpm e2e e2e/enrollment   # enrollment bundle (VITE_E2E_ENROLLMENT=true)
E2E_BASE_URL=http://demo.kenelafia.localhost pnpm e2e e2e/demo   # against `pnpm demo` instead
pnpm smoke demo           # the real images and stack, then Playwright with the API required
pnpm smoke enrollment
```

The visual baselines (`e2e/demo/visual.spec.ts`) are pixels, so they are rendered in one place only:
the pinned Playwright image of the `visual` job in `ci.yml`; an ordinary `e2e/demo` run skips them.
After an intended change, run CI by hand with **update_visual_baselines** ticked, download the
`visual` artifact, look at every changed PNG, and commit them.

`pnpm smoke <demo|enrollment>` builds the real images, starts the product stack on fresh volumes
and runs that Playwright folder against it; `bash scripts/restore-drill.sh` backs the built stack
up, loses its database and an attachment, and restores them by
[infra/scripts/README.md § Restore](infra/scripts/README.md#restore). Both run in CI before any
image is published (`images.yml`).

**Backup script goldens.** `infra/scripts/lib/actions.sh` routes every effect of the backup scripts;
`DRY_RUN=1` logs the decisions and runs nothing, and committed goldens pin their order. After an
intended change: `UPDATE_GOLDENS=1 pnpm test:scripts`, then read the diff.

## Other commands

| Command                                   | What it does                                                         |
| ----------------------------------------- | -------------------------------------------------------------------- |
| `pnpm sync:simulate` / `pnpm sync:demo`   | Push one test patient / the demo dataset to a running API, pull it back and compare (needs the root `.env`, and an API started with `PLATFORM_OPERATOR_MFA_REQUIRED=false`; `SYNC_API_URL` defaults to the native API) |
| `pnpm content:keygen` / `pnpm content:sign` | Clinical content pack signing                                       |
| `pnpm gen:icons`                          | Regenerate the PWA icons                                             |
| `pnpm notices:write`                      | Regenerate `THIRD_PARTY_NOTICES.md` after a dependency change         |
| `pnpm licenses:check`                     | Licence allowlist and notices up to date                             |
| `pnpm vocabulary:fetch` / `vocabulary:load` | Download and load the open OMOP vocabulary packs                    |
| `pnpm analytics:*`, `pnpm data:mapping:upsert` | Data-engineering tooling ([analytics/README.md](analytics/README.md)) |

Repo-wide scripts live in `scripts/`, PWA tools in `apps/web/scripts/`, backup and restore in
`infra/scripts/` (restore order: [infra/scripts/README.md](infra/scripts/README.md#restore)).

## Commits and releases

Commit messages follow Conventional Commits, enforced by commitlint: `type(scope): description`,
with `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore` or `revert`.
semantic-release reads them to pick the next version.

Work lands through a short-lived branch and a pull request; merge when CI is green. Never
force-push or rewrite `main`. Keep commits small.

Landing: the pull request is squash-merged and its title becomes the commit header on `main`, so the
title is a Conventional Commit of at most 93 characters (the merge appends ` (#<n>)`). It merges
once `ci-ok` (the job that passes only when every CI job passed), Security and Commits are green:
`gh pr checks <n> --watch` waits for them all. A second checkout may live in a
`worktrees/<name>` folder (gitignored); an unfiltered `grep` from the root walks those copies too.

No push, merge or tag cuts a release or publishes an image: a person does, by hand — the first
version with a tag, the next ones by a pull request that sets the version in `package.json`, then a
dispatch of `.github/workflows/release.yml`, which tags and publishes the GitHub Release and commits
nothing ([runbooks/release.md](docs/runbooks/release.md)).

## Writing code here

- Strict TypeScript; no `any` without a comment saying why.
- No user-visible text in code: everything goes through `packages/i18n` (French is the default UI).
- No patient data in logs, no secret in code; synthetic data only in tests and demos.
- Fail closed: on error, a protection refuses.
- English everywhere in the repository except the three places the language rule lists.
- Medical logic is flagged for clinician validation.
- Comments explain why; a decision that is not obvious from the code is explained where it applies.
