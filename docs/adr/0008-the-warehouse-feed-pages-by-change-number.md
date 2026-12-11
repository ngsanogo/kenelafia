# 0008. The warehouse feed pages in the order the server accepted the changes

- Date: 2026-12-10
- Status: Accepted

## Context

ADR 0006 numbered every accepted change and moved the workstation pull onto that number, and left
the warehouse feed (`GET /data/entities`) paging by `(updated_at_hlc, id)`. That stamp is the
author's clock at the time of writing. A change sent late, after hours offline or seconds after a
colleague's, carries a stamp the warehouse has already passed: it was never served, and the
pipeline saw a clean end of stream. A late edit that wins a field without a newer record stamp was
never served again either. The warehouse then holds a patient, an allergy or a prescription the
facility has, or an older copy of it, with no error anywhere.

## Decision

- The feed serves the records whose `change_seq` is above the cursor, in that order, and its cursor
  (`since`, `nextSince`) is that number, in decimal digits.
- Each row also carries its `changeSeq`: of two copies of one record, the higher is the newer.
- A cursor of the clock order (`<hlc>` or `<hlc>|<uuid>`) is still accepted and starts the feed
  again from the first change. What a warehouse loaded in that order may lack a change sent late:
  one full pass brings it back. Any other malformed cursor is still refused.

## Alternatives not taken

- **Refusing the old cursors.** A pipeline would stop at its next run and need a person to reset
  its state, to the same full pass.
- **Keeping both orders behind a parameter.** Two paths for one feed, and the one that loses
  changes stays the default for whoever does not change.

## Consequences

- The first run after the update reads every kind once more. A warehouse that loads by id is
  unchanged; one that appends gets each record again once, as it already did after each edit.
- The feed now holds the same guarantee as the workstation pull, and from the same number.
- `/summary` still reports `maxUpdatedAtHlc`; it says how recent the data is, not where to resume.
