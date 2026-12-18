# Lessons

Traps already paid for, so that nobody pays for them twice. One line each: the rule to follow, then
the reason in brackets. Read it before starting; add a line when the owner corrects you or a
mistake costs time. A lesson that becomes a general rule moves to the document that owns the
subject (AGENTS.md, CONTRIBUTING.md, docs/testing.md) and leaves this file. Keep it short.

## Git and pull requests

- Fetch and compare local `main` with `origin/main` before cutting a branch (the checkout was eight
  merges behind once, Dependabot's included).
- Keep a pull request's title to 93 characters: the squash merge makes it the header on `main` and
  appends ` (#<n>)` (#103 landed a 101-character header that nothing can shorten afterwards).

## Tests

- Stage a new file (`git add`) before `pnpm check`: the repository sweeps list files with
  `git ls-files`, so an untracked component is invisible to them (its i18n keys read as dead).

- An oracle that a value is absent must name the value, not a fragment that chance can produce:
  `not.toContain('-04-12')` failed once in ~365 runs when a random date shift landed a visit on a
  12 April (`omop.export.test.ts`).

- `pnpm smoke demo`, `pnpm smoke enrollment` and `scripts/restore-drill.sh` run only in
  `images.yml`, at a release: run them after a change to the stack, the demo or the backups. The
  demo smoke and the drill were both red on `main`, unseen (#144).
- A new journey in `e2e/demo` also runs on a real, shared server at a release (`pnpm smoke demo`):
  take data no other journey uses, or say why it skips there (`E2E_REQUIRE_API`). Three journeys
  were red there and green in CI: a made-up session token, a password prompt, and an appointment
  that `clinic-day.spec.ts` had already used (#166, #171).
- A journey against a shared server cannot rely on today's clinic: whoever opened the demo first
  seeded it at their own time of day, and in the evening nobody is left to check in.
- Demo seed and logout must flush sync under the role that wrote: `/push` authorises the live
  session, not the change's authorId, so an admin or physician outbox handed to a cashier is parked
  as `forbidden_role` (smoke on a shared server).
- A fresh browser on a server-backed demo adopts the pulled cohort before reseeding; a secretary
  must not recreate clinical rows their role cannot push.
- Type every request body a script sends with its contract type (`CreateSiteRequest`): an
  untyped object let `pnpm sync:simulate` run without the time zone the server came to require,
  and no check noticed for two months.
- A fallback clock must belong to what it stands for: a field compared with its record's clock lost
  its first value to any later edit of another field, and the push was acknowledged.

## Shell

- Quote every glob handed to a tool in zsh (`grep --include='*.ts'`): an unquoted pattern that
  matches no file aborts the whole command with "no matches found".

## Server

- An error's `code` says what failed, not which connection: `ECONNRESET` is also a workstation that
  hangs up while sending, and PostgreSQL files a wrong number of parameters under "connection
  exception" (`08P01`). Tell an outage apart where it happens (`isDatabaseUnavailable`).
- A `catch` that names one cause must let the others through: a database outage in the middle of a
  pull was logged as a record that cannot be decrypted.

## Sync

- The clock says which edit wins, never who has received it: a change sent late has an old clock,
  and the workstations that asked for "newer than my last one" never received it (ADR 0006).
- Read a record, merge, then write it whole: take the lock before the read. Two pushes of the same
  record at the same time kept one edit out of two, and both were accepted.
- What a workstation reads must be what the server merged. It read a copy sealed by one workstation,
  which the server could only replace whole, and colleagues' corrections disappeared (ADR 0007).
- The clock learns a received record in the transaction that writes it. It learned at the end of
  the pull: when a later kind failed, the next edit of that record carried an older stamp than the
  value it replaced, and the server kept that value without a word. Only a simulation of several
  workstations under random cuts found it (`sync/syncSimulation.test.ts`).
- A restore is seen only by a count the workstation reads with the acknowledgement of its own
  changes. Read before the push, or for the whole facility, it missed the last pushes, and a
  colleague's pushes brought it back up. A restored server also gave change numbers twice. Only a
  simulation that restores the server found them (ADR 0020).
- What is written in the background may not be there yet when something else reads it. A push could
  read a creation's journal before its seal and send the record without its fields. A test that
  failed only on a busy computer showed it: hold the write at that point to prove such a cause.
- Check types with `pnpm typecheck` (`tsc -b`). `tsc -p apps/web` reports nothing: that config only
  points to others.
- In SQL, `SELECT n::text AS n … ORDER BY n` sorts the text: 10 comes before 9. Write
  `ORDER BY table.n`. A test that failed only in some orders was the one sign of it.
- "At most one" held on each workstation, not after a sync: two that had not synced each wrote a
  weight, a save corrected one, and the dose check could still read the other. Correct them all.
  Until someone corrects them, say so on the visit and the summary: the last value alone looks like
  a single fact.
- A field saved whole keeps one writer's copy: twins registered on two workstations each sent the
  births with their own baby's link, and one link was lost. Merge such a link per element.

## Security

- A kind with no entity-level write gate (`User: null` in `ENTITY_WRITE_PERMISSION`) leaves every
  field open to any role: list each field that changes what an account can do in
  `PRIVILEGED_FIELD_RULES` (a desk could reactivate a former colleague over `/sync/push` until #115,
  rename the account whose name signs a physician's documents until #118, and move a colleague's
  login until the twin rename became recognisable server-side).
- The access journal holds ids, never a patient's name: `TechnicalSupport` reads it without
  `patient:read`. Names are found when it is read (`accessLogPatients.ts`). A search that reads only
  the newest entries answers "nobody" wrongly (#145).
- When a creation path writes a security baseline, also set the SQL column default to the same
  value: an INSERT that forgets the column would otherwise reopen the weaker 001 default
  (`005_site_security_defaults.sql` after #129).
- Never write a server column that mirrors a record (`deactivated_at`, `access_ends_on`) from
  anywhere but `persist.ts`: the next edit of the record undoes it. Read the ADRs of the area before
  changing it (the idle cut-off of #135 did what ADR 0002 had ruled out; ADR 0004 replaced it).

## Forms

- A numeric field is `NumberInput` (or the visit form's `MeasureField`), never React Aria's
  `NumberField` nor `Number(text)`: the first reads in the browser's language and drops the mark it
  does not expect, so `37,5` became 375; the second reads `1 000` as nothing. A coordinate is not a
  grouped number: `12.639` is a latitude, and that reader refuses it on a French screen.
- For a save, a value the person erased and one the form never showed look the same: compare with
  the record as it was when the form opened (`visitMerge.ts`). A visit saved by one person voided
  what a colleague had recorded since, and put back the old value of what they had corrected.
- Save only the fields whose input changed since the form opened (`patientFormChanges.ts`). A saved
  field wins the merge even when nobody touched it: the patient form undid a colleague's newer
  phone number, recounted an estimated age from today, and erased a legacy blood group ("A+").
- One action is often several writes, each its own transaction. A cut between two left a visit
  finished without its follow-up, and a form "completed" without the values it closed. Write the
  record that closes the action last, and make the earlier writes safe to repeat.
- A counter kept beside an append-only journal falls behind it: after a cut between the two writes,
  and when two offline writers merge to the larger count. Where the count decides something, read
  the journal too: a prescription line could be dispensed twice.
- After a nested ledger absorb, re-derive the lifecycle field that the ledger decides. Two
  pharmacists each finishing a different line left both replicas `active`; the lines merged full,
  and status LWW of active vs active never flipped to `completed`.
- A value another live row `supersedes` is not active, even before the old row is voided: a cut
  between those two writes left both undeleted, and readers that only checked `deletedAt` could
  pick the old measure for doses.
- A register counter bumped before the write that uses it must be given back when that write fails,
  or the number is burned. A relative shift over a series must use the starts frozen when the edit
  was decided, or a cut mid-move shifts the moved ones twice on retry.
- An action that creates a row then a dependent one voids the first when the second fails: a stock
  item without its opening movement stayed on the shelf, and booking a waitlist entry twice when
  the mark-booked write was cut made a second appointment. Derive the dependent id from what it
  belongs to so a retry finds it.
