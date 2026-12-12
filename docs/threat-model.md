# Threat model

> What we protect, from whom, across which boundaries, with which shipped control, and what stays
> exposed. This is the maintainer's own model: no independent security review, audit or penetration
> test of the product has taken place. The human security review of the go-live checklist
> ([`compliance/pre-production-gates.md`](compliance/pre-production-gates.md)), which the operator of
> a deployment commissions, starts here. Controls with their code: [`SECURITY.md`](../SECURITY.md).
> Privacy risks R1–R13: [`compliance/dpia.md`](compliance/dpia.md).
>
> Rules: record the model as shipped; a mitigation without a code path is a bug in this file. Never
> call the product "secure": name the control and its residual. The bar the design aims at is OWASP
> ASVS 5.0 Level 2 application-wide and Level 3 for authentication, sessions, authorization,
> cryptography and stored health data, with every OWASP Top 10:2025 and API Security Top 10:2023
> category either addressed or named below as a residual. That is an aim, not a result: nobody has
> assessed the product against those documents. Re-read this file whenever a boundary changes (a
> module with server writes, an auth change, a new egress) and update the residuals first.

## 1. Assets, in order of harm

1. **Patient identity and clinical record**: sealed IndexedDB on each workstation, PostgreSQL,
   attachments in RustFS. Disclosure harms real people; loss or silent corruption harms care.
2. **Write integrity of the record**: a forged dose, allergy or consent harms physically even with
   confidentiality intact.
3. **Clinical rule content**: tampered thresholds turn the safety checks into a harm engine.
4. **Key material**: the workstation DEK, `SYNC_PAYLOAD_SECRET`, `SYNC_IDENTITY_SECRET`,
   `S3_SSE_MASTER_KEY`, `BACKUP_ENCRYPT_PASSPHRASE`, `PERSON_SESSION_SECRET`, `SYNC_TOKEN_PEPPER`,
   `OMOP_PSEUDONYM_SECRET`, the content-signing keys, TOTP secrets. The payload and identity keyrings
   rotate online; the attachment key only by backup-mirror cutover; the backup passphrase only by
   starting a new lineage ([`runbooks/key-rotation.md`](runbooks/key-rotation.md)).
5. **Availability**: the server is the source of truth and each workstation keeps its unsent changes
   in an outbox, so a short outage is tolerable; losing the server and its backups is the
   existential case.

## 2. Components, accounts and entry points

| Component | Role | Zone |
| --- | --- | --- |
| PWA (`apps/web`) | UI, sealed IndexedDB, outbox, sync engine | Workstation |
| `sync-api` | API, merge, RBAC, sessions, MFA, booking, account, platform, warehouse feed, FHIR | Application server |
| PostgreSQL | Multi-tenant store with forced RLS, identity vault, analytic schemas | Internal network |
| RustFS | Attachments, S3 API | Internal network |
| Backup sidecar | Encrypted database and attachment backups | Internal network |
| `web` (nginx) | Serves the PWA; generates the CSP at start | Behind the edge |
| Host edge (Traefik) | TLS; routes and headers come from the stack's labels | The operator's |
| CI and registry | Scanners; build, scan, boot, sign, publish | Supply chain |
| Connected systems | Webhooks, integration API keys | External, untrusted |

| Privileged account | Authority |
| --- | --- |
| Facility clinician or administrator | Role read live from `facility_users`; device bearer + person session |
| Platform operator | Site provisioning; separate sign-in; acts journalled in `platform_audit_log` |
| Warehouse account | Device bearer + `warehouse:read`; no person session, by design |
| Integration API key | The event feed only; stored hashed |
| Host operator | Full environment and volumes: the trusted processor |

| Entry point | Credential |
| --- | --- |
| `/api/v1/book/*` | None. Answers bookable clinicians and free times, never a chart; per-IP limits |
| `/api/v1/ecosystem/register`, `login`, `mfa/complete` | None → patient-account session; shared lockout |
| `/api/v1/facility/login`, `join`, `mfa/complete`; `/api/v1/platform/login` | None → tokens; lockout and rate limits |
| `/api/v1/enroll` | Enrolment secret or a site's installation key |
| `/api/v1/sync/*`, `/api/v1/facility/*` | Device bearer + person session, except the reasoned list in `apps/sync-api/src/auth/personSessionScope.ts` |
| `/api/v1/fhir/R4` | Device bearer + person session + `fhir:read` |
| `/api/v1/data/*` | Device bearer of a `warehouse:read` account |
| `/api/v1/integrations/events` | Integration API key |

## 3. Actors

| Actor | Capability assumed |
| --- | --- |
| Opportunistic thief | Steals a workstation or the server disk; no credentials |
| Careless or curious insider | A valid facility account, wrong habits or intentions |
| Malicious insider with a workstation | Runs code on an enrolled device; replays or forges sync payloads |
| Network attacker | Observes or injects traffic between workstation and server |
| Compromised or coerced host operator | The full server environment: the trusted-processor boundary, deliberately not zero-knowledge |
| Supply-chain attacker | A poisoned dependency, image or CI job |
| Another tenant | A valid account on a different facility of the same server |
| Anyone on the internet | Reaches the booking page and the patient-account door; may hold a stolen password |
| A connected system, or whoever controls its URL | Receives webhooks; may be hostile, or point inside the server's network |

Out of scope, recorded: forensics on seized running hardware (a memory-resident DEK), malicious
firmware, a malicious maintainer (the repository's guards assume an honest but fallible one).

## 4. Trust boundaries

### B1 — Browser ↔ workstation disk

Stolen-device confidentiality is the design case. Every row is sealed AES-GCM under a DEK unwrapped
by a key derived from the user's password (`packages/core/src/keyvault.ts`); the read guard installs
before the database opens and throws otherwise (`apps/web/src/repo/db/readGuardMiddleware.ts`).

**Browser RBAC is advisory.** `apps/web/src/auth/readGuard.ts` keeps an honest screen from showing
another role's rows; it is no boundary against a signed-in person holding the DEK, who can read
IndexedDB with the browser's own tools. The boundary is the server: row-level security, and the role
and the person's exceptions read on each request (ADR 0015). The product cannot see who sits in the chair, so: one person per session, the
inactivity lock (five minutes) left on, no shared password, and the room is part of the control.

### B2 — Workstation ↔ server

TLS ends at the operator's edge; HSTS and the other headers are declared by the stack's labels
(`docker-compose.yml`). Device tokens last 14 days and are stored as peppered hashes; logins have
server-side lockout. A push carries the full patch beside the sealed envelope `enc` (the server is a
trusted processor, stores it encrypted and merges field by field). A pull returns what the server
merged, for the role, and the workstation seals it before writing it to disk (ADR 0007); to a
workstation that does not ask for it, `enc` and the declared clear keys (`stripSealedCleartext`). The
envelope protects the disk (B1), never the workstation from the server. Privileged-field transitions are re-checked against
the author's current role and withdrawn rights (`apps/sync-api/src/sync/apply/authz.ts`); malformed identifiers are refused
before the database. Rate limits count the real TCP peer, and authenticated `/sync/*` is also capped
per device (`apps/sync-api/src/runtime/rateLimit.ts`), which bounds what one stolen device token can
send to the expensive routes.

The person session (20 minutes, renewed while the screen is unlocked, never past 8 hours from the
last password proof, held in memory only) is required on every `/sync` and `/facility` route outside
the reasoned list in `personSessionScope.ts`; a sweep over the real route table fails on any other.
Password change, logout and deactivation bump `session_epoch`, which kills every outstanding token.
Sensitive facility routes demand a password proof less than 15 minutes old.
Whoever holds a second factor shows it before any of theirs is added, replaced or removed, and the
last one stays while the facility requires it.

The patient account (`/ecosystem/*`) has its own 8-hour session (`X-Ecosystem-Session`) that facility
routes refuse. Entering an establishment from the account re-proves the password and runs the same
admission path as a facility sign-in, including that establishment's second-factor rule. Another
establishment opens only by the patient's grant to one clinician; a sensitive visit never leaves its
establishment. An establishment that names an account as its staff opens nothing until the holder
confirms it with the account password, and again after somebody else sets that person's password
there ([ADR 0014](adr/0014-a-workplace-is-confirmed-by-its-holder.md)). A facility can hold a new workstation to a second factor: the password step returns a
short-lived ticket, exchanged with a code for the device bearer.

Two read-only surfaces carry patient data out, each on its own permission. The FHIR API
(`/api/v1/fhir/R4`) needs a person session and `fhir:read`; a search naming a patient carries it in a
POST body, the server logs route patterns, never paths, and journals every disclosure per patient
([`fhir/conformance-profile.md`](fhir/conformance-profile.md#server-read-api)). The warehouse mount (`/api/v1/data`) runs on the bearer of a
`warehouse:read` account and journals every page in the transaction that read it; `GET /data/omop`
serves a pseudonymised, date-shifted archive of consenting patients, refused without
`OMOP_PSEUDONYM_SECRET` or under five persons ([`analytics/README.md`](../analytics/README.md)).

**CSRF does not apply, because of the model.** The API sets and reads no cookie; every credential is
an explicit header the PWA's own `fetch` adds (`Authorization`, `X-Person-Session`,
`X-Ecosystem-Session`, `X-Sync-Enroll-Secret`, `X-Site-Enroll-Token`). CORS names an origin
allow-list, never enables credentials and refuses a wildcard in production (`resolveCorsOrigin`). A
forged cross-site request arrives unauthenticated, and the unauthenticated doors answer with a token
in the body rather than installing browser state. **This lapses the day a cookie-borne session
appears** (for instance if single sign-on is wired). Whoever adds one owes, in the same change:
`SameSite=Strict`, `Secure`, `HttpOnly`, an anti-CSRF token on every state-changing route, and an
`Origin` / `Sec-Fetch-Site` check.

### B3 — Server ↔ its own operator

Stored payloads are encrypted under `SYNC_PAYLOAD_SECRET` (`apps/sync-api/src/crypto/payloadCrypto.ts`),
so the payloads of a stolen dump are ciphertext without that keyring; the operator holding the
environment decrypts the full record.
That is the declared processor model, written into the processor agreement
([`compliance/records-of-processing.md`](compliance/records-of-processing.md)). Controls on the
operator surface: secrets generated, never hand-written; the env file mode 600; no health data in
logs (deny-by-default redaction, `apps/sync-api/src/runtime/observability.ts`); metrics off unless a
token is set.

The analytic copy decrypts on purpose, within bounds. `analytics:extract`
(`apps/sync-api/src/analytics/loadOpsExtractCli.ts`), run by the operator, refuses
`NODE_ENV=production` without `--allow-production`, journals itself as a system read, and writes a
minimised per-site snapshot into `ops_extract.entities`: research-permit patients, an allow-list of
fields, shifted dates, a keyed person key. dbt projects it into `omop_<site>`. Both sit in the same
cluster **outside the at-rest envelope**, so a stolen dump carries that snapshot. `ops_extract` is
owner-only; analysts read `omop_<site>` through one reader role per site; a purge removes the person
from both in its own transaction, and offboarding drops the rows, the schema and the role. Run the
extract only where that warehouse is a declared processing.

### B4 — Tenant ↔ tenant

Row-level security, forced and fail-closed, on every tenant table except the control-plane tables
listed with their reason in `RLS_ALLOWLIST` (`apps/sync-api/src/tenancy/tenantIsolation.test.ts`).
Owner-level queries are named in `apps/sync-api/src/tenancy/rlsScope.ts`, and a guard fails every
suite that reaches another. Site-keyed tables outside `public` carry no tenant grant; the tenant role
cannot run DDL. The identity vault is confined by the same policy, and only its own database role,
entered inside a tenant transaction, holds a grant on it. An architectural sweep fails if a new
tenant table ships without RLS, a site predicate or the right grants. Global-uniqueness channels
(usernames, token hashes) are an oracle on a shared host.

### B5 — Clinical content ↔ the running product

The clinical pack is signed (ECDSA P-256, detached manifest) and verified at every boot, falling back
to `draft` status with a visible warning (`apps/web/src/clinical/contentTrust.ts`). A production build
refuses to boot on a draft pack, and on a pack verified under a development trust anchor
(`shouldRefuseDevAnchorBoot`, `apps/web/src/app/runtime.ts`). ICD-10 codes, which only an operator's
coding pack supplies, are withheld from exports while draft (`diagnosisDisclosure.ts`).
The barrier join keys (drug families, DCI) are inside the signature, so
re-routing a code cannot disarm a barrier. A production image needs a production public key from the
offline ceremony ([`runbooks/clinical-content-ceremony.md`](runbooks/clinical-content-ceremony.md)).

### B6 — Supply chain and CI

| Control | Runs | Can refuse? |
| --- | --- | --- |
| Lint, typecheck, non-database suite | pre-push hook (`pnpm check`) | Yes, the push; it runs none of the scanners below |
| gitleaks (full history), `pnpm audit` at HIGH, Semgrep OSS, Trivy (filesystem and configuration) | `security.yml`, on every pull request and every push to `main` | Yes, the merge, once `main` requires it |
| Build once by digest, layer scan on every platform, boot, tag, keyless cosign signature | `images.yml`, on a release cut or a dispatch, after the stack smokes and the restore drill pass | Yes, the publish |

Dependabot proposes updates; transitive security floors live in `pnpm-workspace.yaml` `overrides:`,
each with its reason; actions are pinned by SHA and scanner images by digest.

### B7 — Continuity

The forge holds an off-machine copy of source and history, refreshed on every push; it does not
protect it (see the residuals). Patient-data backups are the stack's (encrypted, both halves) and the
operator's (off-site copy, disaster recovery).

### B8 — Facility ↔ connected systems

A facility administrator registers a webhook; the server POSTs integration events to it
(`apps/sync-api/src/integrations/`). What leaves is ids and times, never a name, phone or diagnosis.

- **Where it may point** (`addressPolicy.ts`): public unicast only, over HTTPS. Private, loopback,
  link-local (the cloud metadata address included), CGNAT, multicast, documentation and reserved
  ranges are refused in IPv4 and IPv6, mapped and embedded forms included; so are bare host names,
  internal suffixes and credentials in the URL. Loopback exists only behind
  `WEBHOOK_DEV_ALLOW_LOOPBACK`, which a production process refuses to boot with.
- **What is dialled** (`egress.ts`): the name is resolved once, every address vetted, and only vetted
  addresses are dialled, so the connection does not depend on a second DNS answer.
  Redirects are never followed. One deadline covers DNS, connect, TLS and the response head.
- **Signature** (`signature.ts`): `X-Kenelafia-Signature: v1=<hex>`, HMAC-SHA256 over
  `<timestamp>.<raw body>`, the timestamp in `X-Kenelafia-Timestamp`, under a per-webhook secret
  shown once and stored encrypted. `X-Kenelafia-Event-Id` stays the same across retries.
- **Delivery** (`delivery.ts`): a few attempts in process, each outcome recorded; a webhook that keeps
  failing (`WEBHOOK_DISABLE_AFTER_FAILURES`) is switched off. Logs carry ids and error codes, never
  the URL or the body. The durable record is `facility_outbound_events`, served by cursor on
  `/integrations/events` and deleted after 30 days.

## 5. Residual risks

| Residual | Why it remains | What limits it |
| --- | --- | --- |
| The operator can read all health data | Trusted-processor design: the server merges the full payload | Processor agreement; dual custody of the keyring; access journal; auth-refusal metrics |
| An unlocked, signed-in workstation | The product cannot see who sits in the chair | Inactivity lock, session expiry, lockout, workstation rules (B1) |
| Browser RBAC is advisory | Whoever holds the DEK can read IndexedDB | Server RLS and live role checks |
| A script injected in the page, or a copied session token | Header bearers stay usable until logout, an epoch bump or expiry | CSP; short person session with an 8-hour ceiling; session epoch; 15-minute step-up |
| Second factor off on older facilities | A facility row without `mfaMandatory` reads as off | The operator turns it on; new facilities start with it on |
| Patient-account second factor is optional | Enrolment is the person's choice | Password, shared lockout, per-IP limits |
| Platform operator MFA enrollment skipped when `PLATFORM_OPERATOR_MFA_REQUIRED=false` | Default is required (enroll then verify); tests and `pnpm dev` may opt out, the demo stack does not | Leave unset or `true` on patient-facing hosts; TOTP on `/platform/login` + `/platform/mfa/complete` |
| The breached-password check needs the network | Offline sites must still create accounts | Offline deny-list |
| Journal attribution | The access journal's `userId` is declared by the workstation | `authoritative_user_id` and `attested` / `mismatch` / `unbound` labels |
| Shared database, not one per tenant | Product decision | Forced RLS, architectural sweep, cross-tenant probes; one database per tenant only if the product reverses that decision |
| The care perimeter is the facility's shared charts | Practice model, no personal caseload | Access journal |
| A `fhir:read` holder, or a stolen warehouse bearer, reads the whole site | FHIR reads by role; the warehouse feed is headless by design | Per-patient and per-page journal; revocation. An edge access log that records paths records a FHIR resource id |
| The analytic copy sits outside the at-rest envelope | `ops_extract` and `omop_<site>` are plain tables | Pseudonymised, research-permit only, owner-only landing table, per-site reader role, forgotten on purge (`compliance/dpia.md` R13) |
| Whoever holds the server keyring can sign webhooks a receiver trusts | Webhook secrets are encrypted under it | Keyring custody. A retry waiting in memory is lost on restart; receivers reconcile from the feed |
| `main` is unprotected on the forge | Until branch protection requires CI, a force-push or a deletion is possible | Work through pull requests; images published only from an attested commit |
| A Sigstore outage blocks a publish | Signing fails closed | Retry; verify with `cosign verify` at deploy |
| No immutable off-site backup in the product | The off-site copy is the operator's | Distinct credentials, immutable storage ([pre-production gates § B](compliance/pre-production-gates.md#b-deployment-prerequisites)) |
| Key loss destroys data | No escrow, by design | Off-server copies in dual custody (`SECURITY.md`) |
| Attachments sit in RustFS, a young 1.x object store | Sovereign hosting rules out rented object storage | S3 API only; workstation seal; backups of both halves; reviewed version moves |
| No paging rules in the repository | Metrics are exposed; alerting is the operator's | Rules on `kenelafia_auth_refusals_total` and `kenelafia_backup_age_seconds` |
| Clinical predicates are application code, not signed data | The signed pack carries thresholds and join keys | Code review |
| A deployment's recovery time is unknown until rehearsed | The restore runs on the operator's host | A dated restore drill before go-live |
| A workstation that never syncs again keeps erased records | No design reaches a device that never connects | Device revocation, disk encryption |

## 6. What a penetration test probes first

Against a local or staging stack only; never production, never a third-party system.

1. Sync auth: token replay across devices and sites, role-downgrade races, privileged-field forgery
   through hand-built `enc` envelopes, a route reachable without a person session, renewal past the
   8-hour ceiling.
2. RLS: cross-tenant reads and writes through crafted `site_id` values and the global-uniqueness
   channels.
3. Attachments: pre-signed URL scope and lifetime, CORS, an encryption downgrade.
4. Erasure: does a purge reach every replica, the server walk and workstation propagation?
5. CSP and the PWA update path (a stale service worker serving old code).
6. Public and account doors: credential stuffing on `/ecosystem/login`, booking floods and slot
   exhaustion, an account session replayed against `/facility/*`, a grant that opens more than one
   establishment, a workstation enrolled through `/ecosystem/enter` without the second factor.
7. Second factor: ticket replay or reuse after expiry, TOTP replay, `mfa_mode` changed by a
   non-administrator.
8. Webhooks: a URL pointing inside the server's network (directly or by redirect), signature checks
   on the receiving side, an API key used across facilities.
9. FHIR: a read without `fhir:read` or a person session, another site's resource by id or by
   `?patient=`, a bulk export escaping its bound, a read that leaves no journal row.
10. Warehouse mount and `GET /data/omop`: a bearer of another role or site, a page with no journal
    row, a field the facility did not expect to leave.
11. The analytic copy: who can connect to `ops_extract` and `omop_<site>`, whether one site's reader
    sees another's rows, whether an erased patient survives there.
