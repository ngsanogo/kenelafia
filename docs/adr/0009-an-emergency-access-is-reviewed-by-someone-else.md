# 0009. An emergency access is reviewed by someone else, and the decision is recorded

- Date: 2026-12-11
- Status: Accepted

## Context

A break-glass, or a prescription written over a safety barrier, is journalled with a mandatory
reason and flagged for review. The review was a procedure only (`docs/runbooks/break-glass.md`):

- nothing recorded that it had been done, by whom, or with what outcome;
- the reason is encrypted at rest on the server and was never returned by the API, so a supervisor
  could read it only in the local log of the workstation where the override happened;
- nothing stopped the author of an override from being the one who closed it.

## Decision

Each emergency row of the central journal waits for one decision, `justified` or `escalated`,
recorded in `emergency_access_reviews` (migration 011), append-only, keyed by the journal row. The
reviewer holds `admin:access`, gives a recent password proof, and is neither the declared author nor
the person the server proved: the server refuses the author (`emergency.self_review`). A
second decision on the same row is refused (`emergency.already_reviewed`).

The reason is decrypted for that reviewer, one row at a time, under the same password proof, and the
read is journalled (`emergency-access.reason.read`), like the decision (`emergency-access.review`).
The list carries ids and labels only. Settings → Team → "Accès d'urgence à revoir" offers the
decision only once the reason has been read.

## Alternatives not taken

- **A `reviewed` column on `access_audit`.** The journal is append-only for the application role,
  except the re-encryption of `reason`; opening an update on it widens what a compromised role could
  change in the trace that must stay untouched.
- **Returning the reason in the list.** Every reader of the list would hold every reason, and the
  list is read each time the screen opens. One row on request keeps each disclosure named.
- **A free-text note with the decision.** It would be clinical free text at rest, a second
  encrypted field to manage; the decision and the journal say what an audit needs, and an inquiry
  goes to the facility's own procedure.
- **Marking the workstation's local log as reviewed.** The local log is one workstation's copy; the
  server journal is authoritative, and a supervisor must not need the workstation where the
  override happened.

## Consequences

- The reason of an emergency access now leaves the server, to the holder of `admin:access` who asks
  for it with a recent password proof: the runbook's "never returned by the API" no longer holds
  for this one field, and each disclosure is journalled.
- A facility with a single holder of `admin:access` cannot review that person's own overrides. They
  stay pending, visibly, until a second person holds the right.
- The workstation log no longer writes its `reviewed` flag, which nothing ever set to true: the
  review has one home, the server.
- Retention may reap an old journal row; its decision stays, ids only.
