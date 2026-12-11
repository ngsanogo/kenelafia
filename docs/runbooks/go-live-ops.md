# Go-live operations — engineering hand-off

Evidence templates for gate B of [`pre-production-gates.md`](../compliance/pre-production-gates.md).
The operator of a deployment fills the blanks and answers for them: every one is empty here, and
this file is not a tick by itself.

## 1. Forge branch protection (`main`)

On GitHub (Settings → Branches → Branch protection rules / Rulesets):

- [ ] Require a pull request before merging
- [ ] Do not allow force pushes
- [ ] Do not allow deletions
- [ ] Require status checks to pass: **CI**, **Security** (workflow names as shown on PRs)
- [ ] Require branches to be up to date before merging (recommended)

Evidence: export or screenshot of the ruleset dated ____ / by ____.

## 2. `mfaMandatory` on every legacy facility

New sites default on (application writes and the `sites.security_settings` column default,
migration `005_site_security_defaults.sql`). Older rows without the field still parse as **off**.

```sql
-- Dry-run: facilities still off
SELECT id, name, security_settings->>'mfaMandatory' AS mfa_mandatory
FROM sites
WHERE COALESCE((security_settings->>'mfaMandatory')::boolean, false) = false
  AND status = 'active';

-- Apply (after medical/ops policy sign-off)
UPDATE sites
SET security_settings = jsonb_set(
  COALESCE(security_settings, '{}'::jsonb),
  '{mfaMandatory}',
  'true'::jsonb,
  true
)
WHERE COALESCE((security_settings->>'mfaMandatory')::boolean, false) = false
  AND status = 'active';
```

Also ensure `mfaNewDeviceEnabled` stays true when the mandate is on (parser already coerces).

Evidence: query result export dated ____.

## 3. Operator restore drill

Follow [`infra/scripts/README.md` § Restore](../../infra/scripts/README.md#restore). CI
`scripts/restore-drill.sh` is **not** a substitute.

| Field | Value |
| --- | --- |
| Date / operator | |
| Host / stack tag | |
| RTO measured | |
| RPO measured | |
| Erasure ledger re-applied | yes / no |
| Digest-verified restore | yes / no |

## 4. Off-site WORM backups

| Field | Value |
| --- | --- |
| Remote for `backups` | |
| Remote for `pgbackrest_repo` | |
| Credentials distinct from prod | yes / no |
| Object lock / immutability window | |
| Alert when newest copy older than | |
| Last digest-verified restore | |

## 5. Host P1–P8 attestation

Fill against [`SECURITY.md`](../../SECURITY.md#what-the-stack-expects-from-its-host).

| # | Met | Evidence path / ticket |
| --- | --- | --- |
| P1 Bastion | | |
| P2 Admin source restriction | | |
| P3 Service-to-service encryption | | |
| P4 Full-disk encryption | | |
| P5 No Docker socket | | |
| P6 Env-file custody | | |
| P7 Edge TLS + HSTS | | |
| P8 Off-site + restore drill | | |

## 6. Monitoring and env preflight

Engineering-verifiable env checks (demo flags off, CORS not `*`, MFA not bypassed, no
`CHANGE_ME` placeholders, no `TODO (legal)` retention tokens):

```bash
pnpm check:prod-env                 # defaults to .env.prod
CHECK_PROD_ENV_FILE=/path/.env pnpm check:prod-env
```

- [ ] `pnpm check:prod-env` exits 0 against the host's real env file
- [ ] External check reads JSON `status` of `/api/v1/health` (not HTTP 200 alone)
- [ ] Alerts on `kenelafia_auth_refusals_total` (by code)
- [ ] Alerts on `kenelafia_backup_age_seconds` beyond RPO
- [ ] Cosign verify on every promote
- [ ] Prod env has **no** `SYNC_ACCEPT_DEMO_SECRETS`, `VITE_DEMO_BOOTSTRAP`, `VITE_ALLOW_DRAFT_CONTENT`, and `PLATFORM_OPERATOR_MFA_REQUIRED` is unset or `true`

## 7. Platform operator MFA

Unset `PLATFORM_OPERATOR_MFA_REQUIRED` (defaults true) or set `true`. First login enrolls TOTP;
thereafter password + code. Demo may set `false` only on loopback stacks.
