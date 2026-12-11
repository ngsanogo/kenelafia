# Runbook — break-glass and the access journal

Break-glass lets a signed-in user perform an act their role does not normally allow, in an
emergency, by writing a reason. For the eligible acts below a missing right does not stop the act,
and the override writes a row in the access journal described below, for review. It is not a role
change and not a silent grant. Nobody has reviewed this policy: the security and data-protection
review that the operator of a deployment commissions decides whether it stands before real patients
([`pre-production-gates.md`](../compliance/pre-production-gates.md)).

## Eligible acts

`BREAK_GLASS_ELIGIBLE` in `packages/api-contract/src/rbac.ts`:

| Permission | Emergency use |
|---|---|
| `clinical:read` | Open a patient's chart to treat: the night-guard case |
| `clinical:read:sensitive` | Open a sensitive encounter in the same case |
| `data:export` | Export patient data when the holder of the right is unreachable |
| `patient:merge` | Reconcile duplicate records that block care |
| `research:export` | Export a pseudonymised cohort under a traced reason |

Never eligible, whatever the emergency: `clinical:write` (changing the record under a role that
cannot takes a traced role change) and administration (`settings:write`, `user:manage`, `admin:*`).
`assertBreakGlassEligible` refuses them before any override opens.

## Trigger and procedure

Any signed-in facility user facing a care situation blocked by a missing eligible right. There is no
shared break-glass account, so the trace names a person. Only a genuine emergency qualifies, where
waiting for the authorised person or a role change would delay care; convenience is a policy
violation.

1. The user attempts the act. Holding the right means no break-glass.
2. Only for an eligible permission does the screen offer the override; any other is a hard refusal.
3. The user writes the reason: the clinical situation and why the normal path could not wait. An
   empty reason is refused (`BreakGlassReasonRequiredError`).
4. The override is journalled as `break-glass`, pending review, with the actor, the target, the time
   and the reason (encrypted at rest).

## Review

- Each emergency row of the server journal, a break-glass or an overridden safety alert, waits for
  one decision: **justified**, or **to investigate**. A holder of `admin:access` other than its
  author records it **within one working day**: Settings → Team → "Accès d'urgence à revoir"
  (ADR 0009). The server refuses the author, declared or proven, and a second decision on the same
  row.
- The reviewer reads the reason first: the screen offers the decision only then. Reading it and
  deciding each take a recent password proof, and each leaves its own journal row
  (`emergency-access.reason.read`, `emergency-access.review`).
- Optional alert: when a `break-glass` row reaches the server, it emits the integration event
  `break_glass.opened` (audit id, actor id, target id, time; never the reason). A facility that wants
  an immediate alert points a webhook at it in Settings.
- The reviewer checks that the reason describes a real emergency, that the act matches it (the chart
  read is the patient named), and that one user's frequency is not drifting: repeated overrides mean
  the role should be widened through RBAC. An override that cannot be justified is marked to
  investigate and handled under facility policy, as a security incident when it was not justified.
- A facility with one holder of `admin:access` cannot review that person's own overrides: give the
  right to a second person.

## The access journal

| Trail | Where | Covers |
|---|---|---|
| Central journal (`access_audit` + `access_audit_digest`) | Server PostgreSQL | Views, searches, prints, exports, logins and failed logins, break-glass, safety overrides, re-identification, policy changes and merges, pushed by workstations through `POST /sync/audit`; creates, updates and deletes of `Patient`, `FormDefinition` and `FormResponse`, written in the sync apply's transaction; reads and exports of the journal itself; FHIR disclosures, one row per patient; warehouse-feed and OMOP pages; the analytic extract (actor `system`); subject requests and erasures; account, MFA and integration administration |
| Local access log | Each workstation | The same workstation events before they are pushed |
| `platform_audit_log` | Server PostgreSQL | Platform operator acts: site creation, suspension, purge |

Each row stores the declared author and the person the server proved (`user_id`,
`authoritative_user_id`, an `attested` / `mismatch` / `unbound` label), the actor kind (`user` or
`system`), the UTC time, the action and its target, the **names** of changed fields for writes, a
session id and a request id. The reason is encrypted at rest; the API returns it only to the
reviewer of an emergency row, one row at a time, journalled (see Review). Never
stored here: passwords, tokens, API keys, or field values (those stay in the sealed payloads).

Integrity check: each row has an unkeyed SHA-256 digest in a second table, where the application
role can only insert. On the journal itself the application role's one UPDATE grant is the
re-encryption of `reason`, and it deletes only rows older than the 90-day floor. So a row altered or
deleted through the application role shows up; the digest does not prove authorship, and the
database owner can rewrite both tables. Verify with
`pnpm --filter @kenelafia/sync-api audit:verify`.

| Surface | Permission | Returns |
|---|---|---|
| `GET /api/v1/facility/access-audit` (filters `from`, `to`, `userId`, `action`, `targetId`, `limit`, `before`) | `admin:access` | Counts and a page: ids, actions, field names, no reason |
| `GET /api/v1/facility/access-audit/export` | `admin:access` and a recent password proof | CSV of the same columns |
| `GET /api/v1/facility/emergency-access` (`status=pending` or `reviewed`) | `admin:access` | Emergency rows and their decision: ids, no reason |
| `GET /api/v1/facility/emergency-access/:auditId/reason` | `admin:access` and a recent password proof | The reason of one emergency row |
| `POST /api/v1/facility/emergency-access/:auditId/review` | `admin:access` and a recent password proof | Records `justified` or `escalated`, once, never by the author |
| Settings → "Journal d'accès" | `access-log:read` | The workstation's own log |

Reading or exporting the central journal is itself journalled (`journal.view`, `journal.export`).
Retention: `ACCESS_AUDIT_RETENTION_DAYS` (default 730 days, a floor of 90 enforced by the database);
the legal period is `TODO (legal)` in [`retention-policy.md`](../compliance/retention-policy.md).
