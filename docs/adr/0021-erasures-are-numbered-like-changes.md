# 0021. Erasures are numbered like changes

- Date: 2026-12-18
- Status: Accepted

## Context

A workstation deletes an erased record when it reads the erasure on the purge feed, and asks for
what comes after the last number it read (`entity_purges.seq`). That number came from one sequence
for every facility, taken when the row was written, before the commit.

- Two erasures of one facility in flight together (the nightly tombstone sweep and a patient's
  erasure) could commit out of order. A workstation that read the later number in between moved
  its cursor past the earlier one, and never deleted that record: an erased patient stayed
  readable on it. ADR 0006 closed the same gap for changes, not for this feed.
- A restore sets the sequence back (ADR 0020). The next erasures took numbers a workstation had
  already read past, and it never deleted those records.

## Decision

- An erasure takes its facility's next number from the counter the changes use
  (`site_sync_state.last_change_seq`, migration 019), in a trigger, at least the server clock in
  milliseconds. The facility's row stays locked until the commit, so numbers follow the order of the
  commits, and a restore never gives one twice.
- Both erasure paths, the tombstone sweep and a patient's erasure, lock the facility before they
  touch a record, as a push does. Taken in the other order, a push and an erasure of the same record
  would each wait for the other.
- The key of `entity_purges` becomes the facility and its number: two facilities can hold the same
  number.

## Alternatives not taken

- **The global sequence, set to the clock at each erasure.** Two facilities erasing in the same
  millisecond would take the same number, unless every erasure of every facility waited on one lock.
- **Moving the sequence forward when the server starts.** It covers a restore, since the server
  starts again after one, but not two erasures committed out of order.

## Consequences

- A facility's pushes wait while the tombstone sweep or an erasure runs; both are short and rare.
- Numbers already given stay as they are; a workstation's cursor stays valid, and the next numbers
  are above it. Changes and erasures share a counter, so each feed has gaps, which a cursor ignores.
- A number given explicitly on insert is kept. Only the tests give one.
