# 0006. A workstation pulls changes in the order the server accepted them

- Date: 2026-12-01
- Status: Accepted

## Context

A workstation asked for the records whose `updated_at_hlc` was newer than the last one it had
received. That stamp is the author's clock at the time of writing, not at the time of sending. A
change sent late (after hours offline, or only seconds after a colleague's newer one) could carry a
stamp the other workstations had already passed. The server accepted it, and they never received
it: a new patient, an allergy, a prescription, with no error anywhere.

Pushes of one facility also ran side by side. Each one read a record, merged its change, then wrote
the record whole, with no lock between the read and the write: of two pushes that changed different
fields of one record at the same time, the server kept only one, and had accepted both.

## Decision

- Each accepted change takes the facility's next number (`change_seq`, migration 010), and a
  workstation asks for what comes after the last number it received (`sinceSeq`). The clock
  (`updated_at_hlc`) still decides which edit of a field wins; it no longer decides who receives it.
- A push, or the replay of a change under review, first locks the facility's `site_sync_state` row
  and holds it until it commits. Pushes of one facility run one at a time, so a merge never starts
  from a stale record, and numbers follow the order of the commits.
- A trigger gives the number on every insert, upserts included, so that no writer can forget it. A
  row rewritten in place (a purge, a re-encryption) keeps its number and is not served again.
- A workstation without a numbered cursor starts from zero. It receives every record it may read
  once more, page by page and resumable, including those it had missed. Its merge leaves alone the
  records it already holds at the same clock.
- If the server's last number for a kind is below the workstation's cursor, its database went back
  in time: the workstation forgets its numbered cursors and starts again from zero. This is a second
  line of defence, behind the server identity check.

Both sides stay compatible. A workstation sends both cursors; `changeSeqs` in the answer says which
one the server used. An older server ignores `sinceSeq`. An older workstation does not send it.

## Alternatives not taken

- **Stamping late changes again with the server's clock.** The stamp is also the merge order: an
  old edit would win over newer ones, and a late sealed record could be refused.
- **Asking again for a window before the cursor.** Any window is too short for someone who was
  offline longer, and a wide one costs every workstation, every cycle, on slow links.
- **A global sequence without a lock.** Numbers would be given before the commits: a workstation
  could read 11 before 10 is committed, and never ask for 10.
- **Locking only the records of a push.** It would prevent the lost edit but not order the numbers.

## Consequences

- Each workstation's first pull after the update is a full one. On a slow link it can take a while.
- Pushes of one facility wait for each other. A facility has a few workstations and a push carries
  at most 50 changes; one that waits longer than `lock_timeout` (10 s by default) fails and is sent
  again later. Nothing has been measured with many workstations.
- A workstation that has not been updated can still miss late changes.
- The warehouse feed (`/data/entities`) still pages by clock and can still miss them.
- This does not change which copy of a sealed record a workstation reads: a newer `enc` still
  replaces the stored one whole. That is a separate decision.
- The migration numbers the existing records in the order they were served until now, and rewrites
  every row of `entities` once.
