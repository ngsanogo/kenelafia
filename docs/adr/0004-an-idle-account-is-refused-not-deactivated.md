# 0004. An idle account is refused, not deactivated

- Date: 2026-11-30
- Status: Accepted

## Context

A facility may close the accounts nobody uses (`inactiveAccountDays`, 90 days on a new facility).
The first version deactivated the account on the server at the attempt that came too late. The
server account follows the `User` record (ADR 0002), and that record stayed active, so:

- the next edit of the record, even a corrected name, gave the access back;
- the administrator saw an active account, with nothing to press to reopen it;
- only a full sign-in counted as use, not an unlock: someone who unlocks the same workstation every
  morning for months was closed while working every day;
- reactivating an account wrote "now" as its last sign-in, a sign-in that never happened.

## Decision

Idleness is checked at each door that takes a password (sign-in, unlock, entry from the personal
account) and writes nothing, like the last day (ADR 0001). The delay runs from the last password the
server accepted or from `idle_clock_started_at` (migration 007), whichever is later. That start is
the account's creation, then each time access is given back on purpose: an account manager reopens
the account, reactivates it, or moves or lifts its last day. The roster and the access review's
export name the accounts the server refuses, and "Reopen access" gives one back with the same
password and key (`POST /facility/users/:userId/reopen`: `user:manage`, a recent password proof,
journalled). Whoever holds `user:manage` is never idle: someone must be able to reopen the others.

Offline, a workstation counts from the person's last sign-in or unlock on that workstation, the only
use it can witness. It also remembers a closed account the server named at sign-in, so unplugging
the network does not open what the server has just refused.

## Alternatives not taken

- **A server-side tombstone of the `User` record.** The server writes no record of its own (ADR
  0002), and reactivating takes a new password, since deactivation removes the person's key.
- **No offline rule.** Nobody would be refused by mistake, but anyone could avoid the rule by
  unplugging the network cable.
- **Counting synced activity as use.** A workstation left open syncs on its own: that proves the
  workstation is on, not that the person is there.

## Consequences

- Offline, someone who works mostly on another workstation may be refused on one they have not used
  for longer than the delay. Online, the server counts every workstation and its answer wins.
- Someone who worked only offline for longer than the delay is refused when the network returns.
  Their entries stay on the workstation and leave once an administrator reopens the account.
- An account nobody has ever used closes once the delay has run since its creation. Accounts that
  existed before migration 007 start their delay when it runs.
- The person's key stays in the facility's vault. For a departure, deactivate: that removes it.
