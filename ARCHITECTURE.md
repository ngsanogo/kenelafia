# Architecture — Kéné Lafia

How the system is built. Product overview: [`README.md`](README.md). Commands:
[`CONTRIBUTING.md`](CONTRIBUTING.md). Working rules: [`AGENTS.md`](AGENTS.md). App detail:
[`apps/web`](apps/web/README.md), [`apps/sync-api`](apps/sync-api/README.md). When this file and the
code disagree, the code wins: fix this file.

## In one sentence

An online-first React PWA with offline resilience, one SaaS instance for every facility: PostgreSQL
(`apps/sync-api`) is the source of truth; each workstation keeps an encrypted IndexedDB cache and
outbox that it writes atomically and synchronizes automatically.

## Foundation choices

| We use | We do not use |
| --- | --- |
| React + TypeScript, built by Vite, served as static files by nginx | Next.js or any server rendering: the UI runs in the browser |
| Dexie / IndexedDB on the workstation: encrypted cache + outbox | PostgreSQL in the browser: the local store is a buffer, never the source of truth |
| PostgreSQL through `pg`: entities stored as JSONB rows under forced row-level security | Prisma or another ORM |
| Our own FHIR R4 and OMOP CDM mappings, at the boundary | A FHIR store as the chart: the JSONB entities stay the source of truth |
| Self-hosted RustFS (S3 API) for attachments | Any managed third-party service on the health-data path |
| Tailwind CSS + React Aria Components; hand-written SVG charts | A chart library: nothing extra to load on a slow workstation |
| pnpm workspaces + Turborepo | — |

## Repository map

```
apps/web/               The PWA (@kenelafia/web): every screen and every clinical rule, offline included;
                        and, built apart, the patient pages — booking, manage link, public page,
                        directory, the page for professionals (src/patient/)
apps/sync-api/          The central server (@kenelafia/sync-api): Hono + PostgreSQL, the source of truth for every facility
  migrations/           SQL schema and RLS policies, applied in order at boot

packages/api-contract/  The wire contract both sides import: message types, runtime validators, the merge
                        rule, RBAC, module resolution, password hashing, lockout policy (§ The wire contract)
packages/core/          Dependency-free primitives for browser and Node: key vault, hybrid logical clock,
                        UUIDs, phonetic matching, structured identifiers, CSV escaping, signature verification
packages/domain/        Pure entity shapes and business rules (forms dialect, billing, scheduling, catalogs,
                        patient matching, module catalog). No React, Dexie, HTTP or i18n: it exports codes,
                        and the PWA turns them into text
packages/i18n/          Every user-visible string; `fr.ts` is the source locale. The only French in code
packages/omop-cdm/      OMOP CDM builders, conformance checks, coding coverage, CSV/ZIP packaging — shared by
                        the PWA's pseudonymised research export and the server's pseudonymised site export
packages/config/        Shared TypeScript bases, Tailwind tokens, Vitest presets, the root `.env` loader

infra/                  Image configuration: nginx, postgres, pgbackrest, the `backup` sidecar, restore entry points
scripts/                Dev, demo, image and licence tooling
docker-compose.yml      The product stack; `pnpm demo` runs it with `--profile local`
docker-compose.dev.yml  Development infrastructure only: PostgreSQL + RustFS
```

Lint configuration is the root `.oxlintrc.json`; Prettier's options are in the root `package.json`.
OMOP is a boundary format: care is never stored as OMOP tables.

**The server runs compiled packages.** The PWA, the type checks and Vitest read TypeScript sources.
The server runs JavaScript from `node_modules`, so `api-contract`, `omop-cdm` and every `core` or
`domain` module it imports for a value expose `dist/` under the `default` export condition (the
sources stay under `types`, `development` and `production`). A new server import of a `core` or
`domain` module needs that export shape and a line in the package's `tsconfig.build.json`; the
server image proves it loads. A stale `dist/` makes the server run old code while every test passes.

## Data model

Every persisted entity extends `SyncMeta` (`packages/domain/src/syncMeta.ts`):

| Field | Role |
| --- | --- |
| `id` | UUID v4, generated on the workstation, stable for life (= FHIR logical id) |
| `kind` · `siteId` · `originDeviceId` | Entity type · owning facility · creating workstation |
| `version` | Monotonic integer (ETag, FHIR `meta.versionId`) |
| `created*` · `updated*` | Wall-clock provenance: time, author, workstation |
| `updatedAtHlc` | Hybrid logical clock `millis:counter:node` — the ordering authority, not wall time |
| `deletedAt` · `deletedBy` · `deleteReason` · `del` | Tombstone; `del: 0 \| 1` mirrors it because IndexedDB indexes neither `null` nor booleans |
| `fieldMeta` | `{ hlc, deviceId }` per field, so concurrent edits to different fields both survive |
| `enc` | At-rest encryption envelope |

- Entities are declared one file per area under `packages/domain/src/entities/`. `EntityKind` is
  declared once, in `packages/api-contract/src/types.ts`.
- **Append-only kinds** (`APPEND_ONLY_ENTITY_KINDS`: observations, consents, state transitions…)
  are never updated in place: a correction is a new record that supersedes or reverses.
- `AttachmentBlob` and `AccessLogEntry` do not extend `SyncMeta`: attachment bytes travel through
  object storage, and the access log is pushed one way.
- **IndexedDB schema** — `apps/web/src/repo/db/schema.ts` (Dexie, `chromeTransactionDurability:
  'strict'`). One declaration of the current stores and indexes: a change edits it and raises
  `DB_SCHEMA_VERSION`, and Dexie diffs an existing database against it; a change that must rewrite
  stored rows adds a `version(n).upgrade()` block. Patients carry no plaintext name index: search
  runs on an in-memory index (`repo/patientIndex.ts`).

## Write path

Every write goes through `apps/web/src/repo/repository.ts`; no screen writes Dexie directly.

```
1. assertPermissionForContext(ctx, permission)
2. stripProtected(fields), then derive(...)
3. sealRecord(dek, kind, id, payload)                ← before the transaction
   ┌── db.transaction('rw', [table, changeLog, …]) ──┐
4. │ advanceHlc · allocate() · table.add(entity)     │
5. │ appendChangeLog(...) · assertReadBack(...)       │
   └──────────────────────────────────────────────────┘
6. sealChangeLogAfterWrite(...)
```

- Entity state, change-log entry and HLC are written in **one IndexedDB transaction**
  (`chromeTransactionDurability: 'strict'`), so they commit together or not at all: after a power cut
  the store holds the complete "before" or the complete "after".
- An action that writes several records (finishing a visit, recording a birth) is several
  transactions, since crypto runs between them. It writes the record that closes it last, and its
  earlier writes are safe to repeat: a cut leaves the action open, and doing it again finishes it.
- **Crypto never runs inside a Dexie transaction** (WebCrypto is async and would auto-commit it).
- Sync metadata (UUID, HLC, `fieldMeta`, change-log) is captured on the first write, never added
  afterwards.

## At-rest encryption

- **Keys** (`packages/core/src/keyvault.ts`): one random AES-GCM data key (DEK) per facility,
  wrapped under a key derived (PBKDF2) from each clinician's password and from a recovery key. The
  DEK lives only in memory for the session; changing a password re-wraps it and never re-encrypts
  the database. The wraps also live on the server (`facility_key_vaults`), which stores them and has
  no code that opens them: a member's first sign-in on a workstation receives the facility's key
  from there, and wrap changes are published after each sync cycle
  (`apps/web/src/auth/keyVaultSync.ts`). The server does receive each password at sign-in, so the
  wraps are no barrier against whoever controls the server.
- **Two derivations from one password, kept apart.** The key vault derives a key that wraps the DEK
  and never leaves the workstation. `packages/api-contract/src/password.ts` derives the fingerprint
  the server stores and checks; it must be identical on both sides. Do not merge them.
- **What is sealed** (`apps/web/src/repo/sealOptions.ts`): everything except `SyncMeta` and each
  kind's declared clear keys (`ENTITY_CLEAR_KEYS`). The AES-GCM additional data is
  `` `${kind}:${id}` ``, so a blob moved onto another record fails to decrypt.
- **Fail-closed.** With sealing configured and no DEK, a write throws `SealingRequiredError` and a
  sealed read throws `SealedRecordLockedError`. **Filter before hydrating**: a sealed field read on a
  raw row returns nothing, silently.
- **Read guard** (`repo/db/readGuardMiddleware.ts`) intercepts Dexie's read methods and must be
  installed before `db.open()`. In the browser it is advisory; the real barrier is the server's RLS.
- **What it does not guarantee — this is not end-to-end encryption.** Every push carries the full
  patch beside `enc`; the server stores it encrypted under its own keyring (`SYNC_PAYLOAD_SECRET`)
  and merges every field. The server is a **trusted processor**: whoever holds its keyring reads
  identified data. A pull returns the merged record for the role, under TLS, and the workstation
  seals it before writing it (`sync/sealMerged.ts`, ADR 0007). One that does not ask for it, or has no
  facility key, gets `enc` + clear keys (`stripSealedCleartext`). The envelope protects the
  workstation's disk, TLS protects the wire.

## Synchronization

The UI always reads the local cache; `SyncEngine` (`apps/web/src/sync/engine.ts`) refreshes it in
the background and pushes the outbox. With the network down nothing blocks: writes stay local and
sync resumes on return.

**Triggers:** session open, network return (debounced), an interval — shorter while changes wait
in the outbox, with jitter (`apps/web/src/sync/constants.ts`) — and the tab becoming visible again.

**Outbox** (`changeLog`): each entry carries `changeId`, `op`, `version`, `baseVersion`, `hlc`,
`changedFields` and the sealed patch.

```
pending → in-flight → acked
             ├→ error  → pending (backoff)
             └→ review   (never requeued automatically; the server replays)
```

`recoverOutbox()` at startup moves stale `in-flight` entries back to `pending`.

**What syncs:** `SYNCABLE_ENTITY_KINDS` (`packages/api-contract/src/types.ts`). `DebugRecord` stays
local; credentials (`User.passwordHash`) and derived totals are stripped before the wire
(`packages/api-contract/src/sanitize.ts`). Financial and stock journals
replicate as journals: on-hand quantity is derived from the movement journal, never merged as a
counter. The access log goes one way, `POST /sync/audit`.

**Pull order** (ADR 0006): each change the server accepts takes the facility's next number
(`change_seq`), under a lock that also makes the facility's pushes run one at a time. A workstation
asks for what comes after the last number it received, so a change sent late still reaches it. The
clock decides which edit wins, never who receives it. A number is at least the server's clock in
milliseconds, so a server restored from a backup never gives one twice (ADR 0020).

**A restored server** (ADR 0020): the server counts the changes it accepted, for the facility and for
each workstation, and every push answers both counts. A workstation records them with the
acknowledgement; a count below its mark means the server lost what it had sent. It stops, and stays
stopped until a person sends its changes back from the banner. What the server merged then wins
over the local copy of any record with no change left to send.

**Merge** (`packages/api-contract/src/merge.ts`, the same code on both sides): last writer wins per
field by `fieldMeta[field].hlc`. A field the stored record carries without a clock of its own is
compared with the record's clock; one it has never carried takes the first value that arrives, however
late. An in-place change to an append-only kind goes to review. An edit of a record the server does
not hold yet is `deferred`: nothing is recorded, and the workstation sends it again later. Push is
idempotent by `changeId`.

**Review queue.** The server never drops a change it rejects: it sets it aside in `sync_review`.
The queue is shared per facility (the person who arbitrates is often on another workstation, so the
origin workstation is shown), and replay is server-side from the copy it holds, returning the real
verdict (`applied`, `skipped` or `review`). The review route returns metadata only, never a payload.

**Attachments** take a second path. The workstation seals the bytes, uploads them directly to
RustFS with a pre-signed URL, then calls `complete`; the server reads the upload back, checks size
and SHA-256 of the ciphertext, and writes the verified object itself. The metadata syncs as an
ordinary `Attachment` entity. Without object storage configured (`VITE_OBJECT_STORAGE`),
attachments stay on the workstation.

**Workstation enrollment.** A first visit is identifier + password: `POST /api/v1/facility/login`
finds the facility, enrolls the workstation bound to that user, and the local account is created
with the same password. `POST /api/v1/enroll` mints a device token without a user, on the site's
installation key (`X-Site-Enroll-Token`). The device token sits in `sessionStorage`, one key per
site; the person session lives in module memory only. **Settings → Synchronization** shows the
detailed state, the review queue, manual re-sync and token reset; the header badge shows Connected /
Synchronizing / Offline / Error.

## Server

### Credentials

| Credential | Carried as | Proves |
| --- | --- | --- |
| Device token | `Authorization: Bearer` | An enrolled workstation. 32 random bytes, stored as HMAC-SHA256 under `SYNC_TOKEN_PEPPER`; idle expiry with sliding refresh (`apps/sync-api/src/auth/auth.ts`) |
| Person session | `X-Person-Session` | A signed-in facility user. Short-lived HS256 JWT (`jose`), minted by `POST /facility/session`; the role is re-read from the database on every request, so a demotion applies from the next request, and `role = null` refuses |
| Patient-account session | `X-Ecosystem-Session` | One person's account across establishments |
| Operator session | `Authorization: Bearer` | The platform operator, after a password login |
| Integration API key | `Authorization: Bearer` | A facility's machine integration |

### Route groups

All under `/api/v1` except `/metrics`. Wiring and middleware order: `apps/sync-api/src/app.ts`.

| Mount | Requires |
| --- | --- |
| `/health`, `/live`, `/ready` | Nothing |
| `/metrics` | Off (404) unless `METRICS_ENABLED=true`, then `METRICS_TOKEN`; internal network only |
| `/enroll` | Site installation key |
| `/sync/*` (push, pull, audit, review, attachments) | Device token + person session, except the device-only routes listed with their reason in `auth/personSessionScope.ts`; the review queue and reading telemetry need `admin:sync` |
| `/facility/*` | Device token + person session; `join`, `login` and `mfa/complete` are public and rate-limited; `session` takes the device token and the password and mints the person session |
| `/platform/*` (facilities, contracts, `plans`, `leads`, `system-health`) | Operator session; `login` is public and rate-limited |
| `/book/:siteId*` | Nothing: public booking, no chart |
| `/plans` (GET), `/leads` (POST) | Nothing: the professional page's price list and demo request, rate-limited per address |
| `/ecosystem/*` | Patient-account session; `register`, `login` and `mfa/complete` are public and rate-limited |
| `/data/*` (warehouse feed, OMOP export) | Device token + `warehouse:read`, no person session; every page journalled |
| `/fhir/R4/*` (read-only FHIR + bulk export) | Device token + person session + `fhir:read` |
| `/integrations/events` | Integration API key |

There is no direct erase route: an erasure is a data-subject request.

### Multi-facility isolation

One hosted instance serves every facility: one database, one server keyring (with a per-facility
key derivation), one app. The tenant is the site chosen at sign-in and carried by the device token,
never inferred from the host name, so every facility shares the same origin.

PostgreSQL row-level security, **forced and fail-closed**, on every tenant table, with the policy
`site_id = current_setting('app.current_site', true)`. Tenant queries run as the non-superuser role
`kenelafia_app` inside `withTenant(pool, siteId, fn)`; a missing context returns no rows. Control-plane
tables resolved before a tenant exists are listed with their reason in `RLS_ALLOWLIST`
(`apps/sync-api/src/tenancy/tenantIsolation.test.ts`); owner-level queries are named in
`apps/sync-api/src/tenancy/rlsScope.ts`, and a guard fails every suite that reaches any other.
Mechanism and the sweeps that enforce it: [`apps/sync-api/README.md`](apps/sync-api/README.md#multi-tenant-isolation).

### What the server validates

Shape only: UUID v4, vocabularies, structural invariants inside a patch, no secret in a `User`
change, role, author, HLC order, and module gating (a write for a module the site has disabled is
parked `module_disabled`, retryable). **No clinical business rule** — those live in the PWA. A
rejection names the field path and a stable code, never a value.

## The wire contract

`packages/api-contract` is the only description of what crosses the wire, imported by both sides.
A workstation in a remote facility may run an older version for weeks against an up-to-date server,
so a change that compiles and passes every test can still stop it from syncing — or from opening.

**Add, never remove or tighten, without a migration plan.**

- Safe: add an optional field; add an entity kind, a route or an error code; loosen a check.
- Breaks an installed workstation: remove or rename a field it sends or expects; make a field it
  does not send mandatory (its changes are rejected and never leave); tighten a validator without
  checking the data already in circulation; remove a union value (`EntityKind`, review reasons…) it
  may still emit; change a field's meaning without renaming it.
- **`KEY_LEN` in `password.ts` is irreversible.** The Argon2id cost parameters travel with each
  stored hash (values below the floor are refused); the key length does not, so changing it makes
  every stored password unverifiable and locks the whole fleet out.
- `EntityKind` is declared once; the `Record<EntityKind, …>` tables (validation set, read and write
  permissions, clear keys) make the build fail until a new kind is decided everywhere.
- The retryable review reasons are a closed list (`isRetryableReviewReason`): an unknown reason is
  final, so retrying a change refused by the append-only rule does not apply it.

If you change the contract and no test turns red, a test is missing.

## Boundaries that must not leak

- **PostgreSQL is the truth; IndexedDB is cache + outbox.** The screen never reads the
  server directly.
- **Atomic local writes** — a record and its change-log entry commit in one transaction or not at
  all; an action of several records is closed by its last write.
- **Forced, fail-closed RLS** on every tenant table — the most structural server safeguard.
- **Health data stays out of logs**; the clinical access audit is separate from technical logs.
- **Research exports carry no name and no identifier**: they are pseudonymised (still personal
  data) and consent-checked. Re-identifying a pseudonym is its own permission
  (`research:reidentify`), with a bounded purpose and a journal row.
- **One product, modules as stored flags** (`packages/api-contract/src/modules.ts`,
  [ADR 0018](docs/adr/0018-a-new-facility-starts-quiet.md)). `patients` is derived from the
  record, the agenda, or the portal. Prescription, reports, billing, and the optional modules
  require the record. A config that does not say `moduleEntitlements: explicit` is the
  consultation practice a facility saved before modules were sold apart still runs. A facility
  the platform creates is explicit and starts as the pilot practice: record, agenda,
  prescription, reports and billing. Online booking stays closed until that facility opens it.
  The image that ships does not run unsigned decision support. Facility settings refuse
  `moduleFlags`. The server refuses a write to a module that is off, and the workstation takes
  that module's permissions off the session. A module's code must not break the paths that stay
  entitled when it is off.
- **Fail-closed, never fail-open**: a protection that lets traffic through on error is worse than
  none.

## Data flow

```mermaid
flowchart TD
    IN["Clinician input"] --> VAL["Validation + RBAC"]
    VAL --> DB["Atomic write to IndexedDB<br/>sealed entity + outbox (HLC, fieldMeta)"]
    DB --> SE["SyncEngine (automatic)"]
    SE <-->|"push / pull"| API["apps/sync-api<br/>PostgreSQL + RLS, source of truth"]
    DB -->|"sealed bytes, pre-signed URL"| FS["RustFS<br/>attachments"]
    API -->|"signs URLs, verifies uploads"| FS
    OFF["Network outage:<br/>local work continues, deferred sync"] -.-> DB
    API --> OUT["Outbound: FHIR R4 read API · identified warehouse feed · pseudonymised OMOP export · patient account"]
    DB --> RES["Pseudonymised research export (PWA)"]
```

## Elsewhere

- Hosting — edge, TLS, install, deploy, off-site copy — is the operator's, outside this repository,
  as is everything a deployment owes before real patients
  ([`docs/compliance/pre-production-gates.md`](docs/compliance/pre-production-gates.md)).
  Backups cover the database **and** the attachments together; restore order and entry points are
  in [`infra/scripts/README.md`](infra/scripts/README.md#restore).
- Security policy: [`SECURITY.md`](SECURITY.md).
