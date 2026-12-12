# Security policy

This page says what the code does, not what is planned, and it does not say the product is secure.
No independent security review, audit or penetration test of it has taken place, and it has held no
real patient data. The attacker's view and the residual risks:
[`docs/threat-model.md`](docs/threat-model.md).

The operator of a deployment is responsible for it: hosting, the security review, the lawful basis
of each processing, clinical validation and the deployment's regulatory status. What must be true
before real patients:
[`docs/compliance/pre-production-gates.md`](docs/compliance/pre-production-gates.md).

## Reporting a problem

Report a vulnerability privately, through this repository's form on GitHub:
<https://github.com/ngsanogo/kenelafia/security/advisories/new> (the **Report a vulnerability**
button under the Security tab). It opens a report that only the maintainer reads. Say what you
found, how to reproduce it on synthetic data, and what it lets an attacker do. Never open a public
issue carrying health data or exploitable detail before a fix.

One maintainer reads the reports, on a best-effort basis. Expect a first answer within about a
week, then a fix or a reasoned refusal; neither delay is a commitment, and there is no bounty. A
report made in good faith, on your own installation and on synthetic data, is welcome; do not test
against an installation or data that are not yours.

A personal-data breach (loss, unauthorised access or disclosure) at an installation follows its
own clock and procedure, and is its operator's to run:
[`docs/compliance/data-breach-procedure.md`](docs/compliance/data-breach-procedure.md).

## Supported versions

| Version | Security fixes |
|---|---|
| The latest 0.x release | Yes |
| Any earlier release | No |

The first version is 0.1.0. There is no maintained older line: a fix ships in the next release, and
an installation moves to it. While no release exists, a fix lands on `main`.

## Never do this

- Commit a secret. gitleaks scans the full history in `security.yml`.
- Put real patient data in development or test.
- Bypass the hooks (`--no-verify`) as a habit.
- Hand-write `.env.prod`: a base64 generator emits `/` often enough to make `DATABASE_URL`
  unparseable. The operator's generator writes it.
- Deploy to real patients before the reviews of the go-live checklist.

## Two principles

**Fail closed, never open.** A protection that lets traffic through on error is worse than none: it
creates false confidence. When in doubt, refuse.

**Remove a barrier that only pretends.** A decorative defence costs more than it returns, because
people stop looking for the real one.

## Controls in place

Each row names what the code does and where to read it. None has been assessed by an independent
reviewer, and none says what holds in a deployment, which also depends on its host (below).

| Control | Where |
|---|---|
| Forced row-level security on every site-keyed table, with an architectural sweep and cross-tenant probes that fail the suite otherwise; a test checks that the tenant role is refused DDL | `apps/sync-api/migrations/`, `apps/sync-api/src/tenancy/tenantIsolation.test.ts` |
| Workstation encryption at rest, fail-closed: without the key a sealed read throws instead of returning an empty result; the DEK is held in memory and is not written to `sessionStorage` | `apps/web/src/auth/vault.ts`, `apps/web/src/repo/db/readGuardMiddleware.ts`, `apps/web/src/auth/tabSession.ts` |
| Server encryption at rest: payloads under `SYNC_PAYLOAD_SECRET`, the identity vault under `SYNC_IDENTITY_SECRET` behind its own database role, attachments sealed by the workstation plus bucket encryption, encrypted backups | `apps/sync-api/src/crypto/`, `infra/scripts/` |
| Server-side RBAC with the role read live from `facility_users`; a person's `UserPolicy` exceptions applied on every `requirePermission` gate, on sync read/write, and on attachment bytes (a withdrawal always, a grant only from a closed list, [ADR 0015](docs/adr/0015-an-exception-grants-from-a-closed-list.md)); privileged fields re-checked against the author's current rights, among them an account's role, its deactivation or reactivation, and its last day (`user:manage` only; past the day every door refuses the person, [ADR 0001](docs/adr/0001-an-account-ends-on-a-day.md)), its name, which signs its holder's documents, and its login (the holder or `user:manage`; any workstation may write the twin rename a sync calls for) | `packages/api-contract/src/rbac.ts`, `apps/sync-api/src/auth/auth.ts`, `packages/api-contract/src/privilegedFieldCoverage.test.ts` |
| Pull and sync summary honour `UserPolicy` revokes (`canReadEntity`); a revoked `patient:read` projects the clinical stub only. Visits marked `sensitive`, and rows that name them, leave as clear-key stubs unless the caller holds `clinical:read:sensitive` | `apps/sync-api/src/sync/routes.ts`, `apps/sync-api/src/sync/sensitiveAccess.ts`, `apps/sync-api/src/crypto/identityVault.ts` |
| Prescription lines never grow after first materialisation (append via LWW refused; dispensed quantity may still increase) | `packages/api-contract/src/merge.ts` `absorbPrescriptionLines` |
| Platform operator: password policy via `accountPasswordIssue`; TOTP MFA required by default (`PLATFORM_OPERATOR_MFA_REQUIRED`) | `apps/sync-api/src/platform/bootstrap.ts`, `apps/sync-api/src/platform/mfa.ts` |
| CI refuses a stale `packages/{api-contract,omop-cdm}/dist` vs `src` (`pnpm check:dist`) | `scripts/check-package-dist-fresh.mjs`, `.github/workflows/ci.yml` |
| Clinical audit seal; access journal with a per-row integrity digest; break-glass with a mandatory reason | `apps/web/src/repo/auditSeal.ts`, `apps/web/src/repo/accessLog.ts`, [`docs/runbooks/break-glass.md`](docs/runbooks/break-glass.md) |
| TLS and HSTS at the operator's edge; security headers declared by the stack's labels | `docker-compose.yml` |
| CSP generated at container start: `default-src 'self'`, no `'unsafe-inline'` or bare `'unsafe-eval'`, `frame-ancestors 'none'`, `object-src 'none'`; nginx refuses to start without it; the end-to-end suites run under it | `apps/web/docker-entrypoint.d/50-csp.sh`, `apps/web/src/test/sweeps/cspSnippet.test.ts` |
| Passwords: Argon2id, a policy, an offline deny-list, a breached-password range check on server-side writes, lockout and rate limits | `packages/api-contract/src/password.ts`, `apps/sync-api/src/auth/breachedPassword.ts`, `apps/web/src/auth/lockout.ts` |
| Second factor (TOTP, or WebAuthn once `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` are set) before a new workstation gets its bearer, mandatory for new facilities; optional TOTP on the patient account; a 15-minute step-up on sensitive facility routes | `apps/sync-api/src/mfa/`, `apps/sync-api/src/auth/personSession.ts` |
| Device tokens of 14 days, stored as hashes under a distinct `SYNC_TOKEN_PEPPER` | `apps/sync-api/src/auth/auth.ts` |
| Identifiers validated before the database; payload structure validated on push | `packages/api-contract/src/validation.ts`, `packages/api-contract/src/payloadInvariants.ts` |
| Rate limits per address and per device | `apps/sync-api/src/runtime/rateLimit.ts` |
| Public booking answers no chart and stores the booker's identity encrypted | `apps/sync-api/src/booking/` |
| Integrations: events carry ids and times only; webhooks to public HTTPS addresses only, HMAC-signed; API keys stored hashed | `apps/sync-api/src/integrations/` |
| Subject requests: an access copy, erasure over the merge family, an erasure ledger re-applied after every restore | `apps/sync-api/src/rights/`, `apps/sync-api/src/sites/entityPurge.ts` |
| Log fields redacted by name, deny by default, to keep health data out of logs; metrics off unless switched on, and then behind a token | `apps/sync-api/src/runtime/observability.ts` |
| Supply chain: gitleaks, Semgrep OSS, Trivy and `pnpm audit` (blocking at HIGH; Trivy skips an advisory that has no fix) in `security.yml`; actions pinned by SHA, scanner images by digest; Dependabot; images built once by digest, scanned, then tagged and signed with keyless cosign, and those of the latest release scanned again every night | `.github/workflows/security.yml`, `.github/workflows/images.yml`, `.github/workflows/published-images.yml`, `.github/dependabot.yml` |

An advisory with no fix is waived by name in `pnpm-workspace.yaml` (`auditConfig.ignoreGhsas`), with
its reason; never use `--ignore-unfixable`, which can pass over a fixable advisory. Transitive
security floors live in `pnpm-workspace.yaml` `overrides:`, each with its reason. Semgrep matches
patterns; it does not replace a human review.

**No anti-CSRF token, by design.** The API sets and reads no cookie; every credential is a header
the PWA's own `fetch` adds, and CORS names an origin allow-list without credentials, so a forged
cross-site request carries no credential. The reasoning lapses the day a cookie-borne session
appears; what that change then owes is in [`docs/threat-model.md`](docs/threat-model.md) (B2).

## Sessions and tokens

- The **device bearer** identifies the workstation (14 days, sliding). Alone it reaches only
  `/sync/status`, `/sync/summary`, `/sync/telemetry`, `/sync/purges`,
  `POST /facility/session` (which mints a person session from the password) and, for a
  `warehouse:read` account, the journalled feed `/data/*`.
- The **person session** (`X-Person-Session`, HS256 signed with `PERSON_SESSION_SECRET`) is required
  on every other `/sync` and `/facility` route, reads included. It lasts 20 minutes, renews while the
  screen is unlocked, never outlives 8 hours after the last password proof, and lives in memory only;
  the inactivity lock (5 minutes) drops it. Logout, password change and deactivation bump
  `session_epoch`, which invalidates every outstanding token. The exceptions are listed in
  `apps/sync-api/src/auth/personSessionScope.ts`; a sweep test fails on any other route that answers
  without it.
- Other credentials, each accepted on its own routes only: the patient-account session
  (`X-Ecosystem-Session`, 8 hours, `/ecosystem/*`); an integration API key (`GET /integrations/events`);
  the MFA tickets exchanged with a code at `/facility/mfa/complete` and `/ecosystem/mfa/complete`;
  the platform operator session (`/platform/*`); a site's installation key on `/enroll`.
- Rotating `PERSON_SESSION_SECRET` signs everyone out; workstations keep their data
  ([`docs/runbooks/key-rotation.md`](docs/runbooks/key-rotation.md)).
- **The browser is not the access boundary.** Role checks in the page are advisory: whoever holds the
  decryption key at the keyboard can read the local database. The server re-checks the role. Run
  each workstation as a trusted seat: one person per session, inactivity lock on, no shared password,
  the room closed.

## Secrets to keep off the server

| Secret | If it is lost |
|---|---|
| `SYNC_PAYLOAD_SECRET` (every generation) | Every stored record decrypts to nothing after a "successful" restore. Rotates online |
| `SYNC_IDENTITY_SECRET` | The same for the identity vault. Rotates online |
| `S3_SSE_MASTER_KEY` | Attachments on the live volume become unreadable. Rotates only by backup-mirror cutover; swapping the value on a full volume is a wipe |
| `BACKUP_ENCRYPT_PASSPHRASE` | Every backup of that lineage is unrecoverable. It cannot be rotated in place: a new passphrase starts a new lineage. Keep it in dual custody |

Recoverable with work: `PERSON_SESSION_SECRET`, `SYNC_TOKEN_PEPPER`, `PLATFORM_OPERATOR_PASSWORD`.
Procedures: [`docs/runbooks/key-rotation.md`](docs/runbooks/key-rotation.md). Custody is `.env.prod`,
mode 600 from creation, on an encrypted disk; Compose refuses to start without each secret.

## One API process

Rate-limit counters live in the API process, so a second replica would multiply every budget. Boot
refuses `RATE_LIMIT_INSTANCES` greater than 1 with `RATE_LIMIT_SCOPE=process`
(`requireRateLimitTopology`, `apps/sync-api/src/config.ts`). Horizontal scale is a new decision, not
a setting.

## What the stack expects from its host

Hosting (edge, TLS, install, deploy, off-site copy, disaster recovery) is the operator's, outside
this repository, and so is the responsibility for it. Neither the images nor `docker-compose.yml`
can enforce the rows below; a deployment that misses one says so in writing in its go-live record,
with dated evidence for the others.

| # | Requirement on the host | What the product gives instead |
|---|---|---|
| P1 | Administration only through a bastion, with named, individually revocable accounts and a session record; no shared account | Operator commands (`site:export`, `site:purge`, migrations, rekey) are named, and the destructive ones write `platform_audit_log` |
| P2 | Administrative paths (bastion, platform console, database, object-store console) refuse sources outside the region the deployment decides, exceptions recorded with a reason and an end | No flag: a setting nothing enforces would be false confidence |
| P3 | Traffic between services authenticated and encrypted | One internal network with no host port and no shared credentials. **The stack does not encrypt traffic on it** |
| P4 | Full-disk encryption of every volume (`pgdata`, RustFS data, `pgbackrest_repo`, `backups`, the erasure ledger), the key destroyed at retirement | Application-level sealing of payloads, vault, attachments and backups |
| P5 | No Docker socket in a production service | `scripts/check-compose-hardening.mjs` fails on a production service that mounts it |
| P6 | The mode-600 env file readable and backed up by named people only | Compose refuses to start without each secret. Secrets sit in the process environment: a strict "no secret in a process environment" reading is not met |
| P7 | Edge TLS 1.2 or later (1.3 preferred), modern ciphers, HSTS verified on the real domain | HSTS and headers declared by the stack's labels |
| P8 | An off-site copy of `backups` and `pgbackrest_repo` with distinct credentials, and a dated restore drill | Restore order and entry points in [`infra/scripts/README.md`](infra/scripts/README.md#restore) |

**RustFS.** Attachments, half of each patient record, sit in RustFS, a young 1.x object store on the
health-data path: read it only through the S3 API, move its pin only as a reviewed migration, and
watch its releases.
