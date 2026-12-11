# @kenelafia/sync-api — the central server

Hono + PostgreSQL. It is the facility's **source of truth**: workstations push their changes here
(idempotent by `changeId`) and pull the central state into their local cache. The PWA never queries
it for display; it reads its own cache, which `SyncEngine` refreshes in the background. The server
talks to PostgreSQL through `pg` directly — JSONB entities under row-level security, no ORM.

How the whole system fits together — credentials, route groups, sync, encryption:
[`ARCHITECTURE.md`](../../ARCHITECTURE.md). Commands for the whole repository:
[`CONTRIBUTING.md`](../../CONTRIBUTING.md).

## Where the code lives

`src/` holds `index.ts` (boot), `app.ts` (route wiring and middleware order), `config.ts`
(environment reads) and one folder per concern. A folder with a `routes.ts` owns an HTTP surface;
the others are shared machinery.

| Folder | What it holds |
| --- | --- |
| `auth/` | Device bearer (`auth.ts`), person session and its scope (`personSessionScope.ts`), login lockout, breached-password check, auth signals |
| `crypto/` | Payload seal (`payloadCrypto.ts`), keyring rotation (`payloadRekey.ts`, `rekeyRun.ts`, `rekeyCli.ts`), identity vault, secret-from-environment reads |
| `tenancy/` | The owner-query allow-list (`rlsScope.ts`), the guard every suite runs under, the tenant-isolation sweep |
| `db/` | Pool and `withTenant` (`db.ts`), migrations runner, bounded concurrency |
| `sites/` | Site lifecycle: identity, sweep, offboarding purge, retention authorisation, erasure ledger, export and purge CLIs |
| `audit/` | Access-audit digest, integrity and purge; security incidents; entitlement review; `auditVerifyCli.ts` |
| `runtime/` | Process concerns: runtime config, shutdown, timeouts, request deadline, rate limit, observability, telemetry, RFC 9457 problems |
| `jobs/` | Background job definitions, scheduler and ticker |
| `sync/` · `attachments/` | `/sync`: push, pull, audit, review; attachment upload, verification and promotion. `apply.ts` and `serverHlc.ts` are the merge core |
| `facility/` · `platform/` · `ecosystem/` · `booking/` · `enrollment/` · `health/` | One HTTP surface each |
| `commercial/` | Offers, a facility's contract and prospects' demo requests: public `/plans` and `/leads`, mounted on `/platform` and `/facility` too |
| `agenda/` | Free-time index the public booking page and the SMS earlier-slot offers read |
| `sms/` | Text gateway, outbox, booking confirmations / reminders, and worklist recalls |
| `demo/` | Synthetic facility, directory listings, example offers and the patient account seeded for `pnpm demo` |
| `mfa/` · `verification/` · `rights/` | TOTP and WebAuthn, the facility verification desk, data-subject requests — services mounted by `facility/` and `platform/` |
| `data/` · `fhir/` · `omop/` · `analytics/` · `vocabulary/` | Warehouse feed, read-only FHIR R4, OMOP export, the dbt landing extract, OMOP vocabulary packs |
| `integrations/` · `storage/` | API keys and webhooks; the S3 / RustFS client |
| `test/` | `support.ts`: `requireDatabase` / `requireObjectStorage` |

Route groups and the credential each one requires are tabled in
[`ARCHITECTURE.md` § Server](../../ARCHITECTURE.md#server); each folder's `routes.ts` is the
complete list.

## Rules in this package

- **Forced, fail-closed row-level security on every tenant table.** A new table with `site_id`
  arrives with its RLS policy in the same migration; the sweep fails otherwise — add the policy,
  never bypass the sweep. See [Multi-tenant isolation](#multi-tenant-isolation).
- **Every query on a forced-RLS table runs as the tenant role**, inside `withTenant` (or `asTenant`
  within an owner transaction). If a query only works as the owner and `src/tenancy/rlsScope.ts`
  does not name it, the query is wrong, not the role.
- **`role = null` refuses.** Never reintroduce an exemption.
- **Module gating on push.** A write whose entity belongs to a module the site has disabled is
  parked `module_disabled` (retryable on requeue). Flag resolution lives in
  `@kenelafia/api-contract` (`resolveModuleFlags`, `ENTITY_KIND_MODULE`); do not restate the
  matrix here.
- **No clinical business rule on the server.** Doses and interactions are checked in the browser.
  Making the server re-check one is a medical-logic change that needs a qualified clinician's
  validation.
- **The server reads health data in clear — deliberately.** The push wire carries the full patch
  beside `enc`, and `saveEntity` stores the full payload, encrypted at rest under the server
  keyring. The host is a **trusted processor**: it merges every field (`mergeSealedPayload`),
  enforces the privileged-field rules it can only check by reading them, and serves the warehouse
  feed. A pull returns the merged record for the role, and the workstation seals it (ADR 0007); a
  workstation that does not ask for it still gets `stripSealedCleartext`. Do not "restore" a push or storage strip to
  look more private: it disarms the privileged-field rules and starves the feed, for a
  confidentiality the product does not claim — never claim zero-knowledge. The security and
  data-protection review required before real patient data covers this design.
- **No patient data in logs**, including on error. A rejection names a field path and a stable
  code, never a value.
- **Wire types live in `packages/api-contract`**, shared with the PWA. Never duplicate a type here:
  change the contract, under the compatibility rules of
  [`ARCHITECTURE.md` § The wire contract](../../ARCHITECTURE.md#the-wire-contract).

### Development-only switches

- `SYNC_EXPOSE_DEV_ENROLL_SECRET=true` exposes `GET /api/v1/dev/enroll-secret` and lets
  `/api/v1/enroll` accept the shared `SYNC_ENROLL_SECRET` (then required at boot). Never in
  production.
- `WEBHOOK_DEV_ALLOW_LOOPBACK=true` lets a facility webhook reach a receiver on the same machine
  over plain HTTP. The API refuses to boot with it under `NODE_ENV=production`.

## Local startup

From the repository root:

```bash
pnpm dev                     # PostgreSQL + RustFS + API + PWA (recommended)
pnpm db:up && pnpm dev:api   # API only
curl http://localhost:3100/api/v1/health
```

## Migrations

SQL files in `migrations/`, applied at startup by `runMigrations` (`src/db/db.ts`):

1. a PostgreSQL **advisory lock** — two servers starting together do not migrate in parallel; the
   second waits;
2. a **`schema_migrations` ledger** — each applied file is recorded by name and never replayed.
   Each migration runs in its own transaction.

`001_schema.sql` is the whole schema, organised by concern; a later change is `002_…`.

- One file per migration, `NNN_description.sql`, the number ascending and never reused.
- **A committed migration is immutable.** Editing an applied file does nothing — its name is in the
  ledger, so the change silently never reaches the database. Fix with a new migration.
- A new table with `site_id` ships with its RLS policy in the same migration.

## Multi-tenant isolation

One shared database, and PostgreSQL itself refuses out-of-scope rows — not one database per site.

The pool connects as the database owner, which RLS never constrains. Every query on a forced-RLS
table therefore runs inside a tenant transaction — `withTenant(pool, siteId, fn)`, or
`asTenant(client, siteId, fn)` inside an owner transaction that must also write a cross-tenant row —
which switches to the tenant role:

1. `set_config('role', 'kenelafia_app', true)` — a non-superuser role, so RLS applies;
2. `set_config('app.current_site', siteId, true)` — the transaction's tenant filter.

The exceptions — queries that run before a site can be named, or that span every site by
definition — are listed with their reason in `src/tenancy/rlsScope.ts` (`POOL_LEVEL_RLS_ACCESS`).
Every suite runs under a guard (`src/tenancy/rlsScopeGuard.ts`, installed by `vitest.setup.ts`)
that refuses any other forced-RLS query outside a tenant transaction.

`src/tenancy/tenantIsolation.test.ts` checks on a real database:

- **fail-closed**: without tenant context, the tenant role sees no rows;
- a cross-site read is blocked at SQL level, even without `WHERE`;
- a write with a spoofed `site_id` is rejected by `WITH CHECK`; cross-site `UPDATE` / `DELETE`
  touch zero rows;
- **architectural sweep**: a tenant table (a `site_id` or `*_site_id` column, or a foreign key to
  `sites`; ordinary or partitioned) without forced RLS, or with a permissive policy that does not
  name the site, fails the suite. The tables deliberately left without RLS are listed in
  `RLS_ALLOWLIST` with their reason;
- **grant sweep**: the tenant role holds no write on a table without RLS and reads only listed
  columns of one that names a site; a view it can read must be `security_invoker`;
- the guard watches exactly the tables the catalog forces, and refuses a tenant helper handed an
  owner client.

`sync_received` and `sync_review` are keyed `(site_id, change_id)`, so a client-chosen `changeId`
cannot collide across tenants. `devices.id` is a global key: the enrollment and sign-in upserts
refuse a device id owned by another site (`enroll.device_conflict`).

## Tests

```bash
pnpm test:server    # starts the dev PostgreSQL + RustFS (`pnpm db:up`), then runs this suite
```

- The root `pnpm test` **excludes** this package: it proves nothing about the server. A bare
  `turbo run test` includes it, and then needs the database up.
- Every test file runs in a database of its own, cloned from a template the run migrates once with
  the product's migration runner, and dropped when the file ends (`vitest.globalSetup.ts`,
  `vitest.setup.ts`). The names derive from `TEST_DATABASE_URL` (default `kenelafia_test`, which
  must end in `_test`) plus a run id, so two checkouts never share one; a crashed run's databases
  are swept six hours later. Files run in parallel and in a random order.
- Integration suites require the database through `requireDatabase` / `requireObjectStorage`
  (`src/test/support.ts`): without it they **fail** instead of passing empty.
