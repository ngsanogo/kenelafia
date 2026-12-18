# 0020. A restored server cannot hide what it lost

- Date: 2026-12-18
- Status: Accepted

## Context

A workstation marks a change accepted when the server says so and never sends it again. When the
server's database is lost and restored from a backup, what it accepted since that backup exists only
on the workstations. The server reports how many changes the facility has accepted; a workstation
remembers the highest count it saw and, when the count falls below it, stops and offers to send back
what it holds (`resumeAfterServerRollback`).

A simulation of several workstations whose server is backed up and restored at random
(`sync/syncSimulation.test.ts`) lost writes in 39 schedules of 100, five ways:

- A workstation read the count at the top of a cycle, before its push. A restore that lost only its
  last push left the count at its mark, and those changes were lost without a word.
- The count is the facility's. After a restore, a colleague who synced first sent their own changes
  and brought the count back above the mark of a workstation whose changes were gone.
- A recorded rollback was forgotten once the count was back above the mark, before anything was
  sent back.
- A workstation that sent its changes back could send an edit of a colleague's record before that
  colleague sent the record itself. The server parked the edit (`update_without_base`) until someone
  replayed it by hand.
- A restored server gave again the change numbers it had given before the loss. A workstation whose
  cursor had passed them never received the changes that took them. A local copy stamped by the
  lost server stayed newer than what the restored server served, and was kept.

## Decision

- The server counts the changes each workstation sent (`devices.accepted_changes`, migration 017),
  beside the facility's count. Only that workstation's pushes move it. `/sync/status` reports it
  for the asking workstation, and every push answers both counts once its changes are in.
- The workstation records what a push answered in the transaction that marks the changes accepted:
  every change it holds as accepted is under its marks. Either count below its mark is a rollback.
- A recorded rollback stays until the person sends the changes back, whatever the counts say next.
  A stored divergence stops the cycle even when the identity request itself fails.
- An edit of a record the server does not hold is not parked. The push answers `deferred`, nothing
  is recorded, and the workstation sends it again later.
- A change number is at least the server's clock in milliseconds (migration 018). A restore takes
  minutes; by then every number given before it is below the clock.
- What the server merged wins over a local copy with no unpushed write, whatever its stamp. The
  workstation's own changes left first, so the server's record holds them.

## Alternatives not taken

- **A generation the server changes when it starts on a restored database** (PostgreSQL's timeline,
  a mark written by the restore procedure). A snapshot of the host's disk rolled back keeps the
  timeline, and a step an operator must remember is a step that gets forgotten.
- **Keeping the facility's count alone and checking it after each push.** A colleague's push can
  still bring it back above the mark before this workstation looks.
- **Resuming without asking.** Sending everything back is safe, but the person should know the
  server lost recent work; the banner stays.

## Consequences

- With these, the same simulation loses no write in 3,000 schedules with restores, nor in 3,000
  without. Numbers still follow the order of acceptance (ADR 0006); they only start higher.
- After a restore, each workstation that sent something the server lost stops and shows the banner;
  sending back is one action, as before. Workstations that lost nothing carry on and receive what
  the others send back.
- Change numbers jump to the clock on the first change after migration 018. Cursors already held
  stay valid: numbers only grow. They stay below 2^53 for centuries and within the 15 digits a
  cursor may carry.
- A server whose clock is set back further than the restore took could give a number twice. The
  host's clock is kept by NTP.
- A deferred edit whose record never arrives is sent again at every cycle, at most every five
  minutes, and stays in the workstation's count of changes to send.
- An older workstation treats `deferred` as a failed change and sends it again: the same result.
- The erasure feed (`entity_purges.seq`) is still numbered by a sequence that a restore takes back.
  The erasure ledger is applied again after every restore; a workstation's purge cursor past the
  restored sequence is not handled here.
