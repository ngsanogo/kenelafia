# 0002. An access review decides each account

- Date: 2026-11-29
- Status: Accepted

## Context

The periodic entitlement review was one press: "Valider la revue" recorded every active account as
attested. Nothing showed that anyone had looked at each account, and nothing recorded what a review
took away. An auditor of a health-data host asks for a decision per account, by someone allowed to
change it, and the list of what was removed.

## Decision

A review records a decision for every account still open on the server: keep it, or remove its
access. The server refuses a review that leaves an open account without a decision
(`review.incomplete`), keeps one already closed, or names one the facility does not hold
(`review.unknown_account`), and records nothing then. `entitlement_reviews` keeps the accounts kept
(`subject_user_ids`) and those removed (`removed_user_ids`, migration 004); the export says, for
each account, what the latest review decided.

A removal is a deactivation, made by the workstation before the review is sent, through the same
sync as any other: the review never says removed of an account that kept its access, and the
person's key leaves the vault as on any deactivation. One's own account can only be kept.

## Alternatives not taken

- **The server deactivates the removed accounts itself.** The `User` record is the source the
  account follows (`persist.ts`), and the server writes no record of its own: the next edit of the
  record would have reopened the account.
- **A third decision, "give a last day".** The last day (ADR 0001) is set from the list, before or
  after a review; a review that only keeps or removes stays short.
- **Reviews in steps, saved line by line.** A facility has tens of accounts, not thousands: one
  sitting covers them, and a half-done review would be one more thing to track.

## Consequences

- A workstation that has not pulled an account the server holds, or holds one the server has not
  received, cannot record a review until it syncs: the screen says so.
- A removal that reaches the server after the review is still counted as decided, since the
  account may already be closed when the review lands.
