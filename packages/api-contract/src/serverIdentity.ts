/**
 * Is the server still the same server, and has it moved backwards?
 *
 * A workstation acknowledges a change and never offers it again: `selectPendingChanges` only ever
 * looks at `pending` and `error` rows, so an `acked` one is gone from the outbox forever. That is
 * correct while the server keeps what it accepted, and silently catastrophic when it does not —
 * because the tenant was wiped and re-provisioned behind the same site id (minted client-side, so
 * nothing about the request looks wrong), or because the database was restored from backup, with
 * the device token inside the dump so there is not even an authentication error to notice. Either
 * way the workstation carries the only surviving copy of clinical data and has no way to know, no
 * way to say so, and no way to send it back. Without this check the app is worse than silent: it
 * re-enrolls, the sync succeeds against the empty server, and the badge goes green.
 *
 * TWO SIGNALS, because neither covers both cases:
 *
 *  - `siteEpoch` — a UUID minted when the site's sync state is first created. Catches *replaced*.
 *    It CANNOT catch a restore: `pg_restore` brings the epoch back identical, which is the whole
 *    reason the second signal exists.
 *  - `acceptedChanges` — a counter incremented in the same transaction that records an accepted
 *    change. It only ever rises in normal operation, so observing a value BELOW the highest one
 *    ever seen means the server lost writes it had already acknowledged.
 *
 *  - `deviceAcceptedChanges` — the same count, for the changes of the workstation that asks alone
 *    (ADR 0020). The facility's count can climb back above a workstation's mark before it looks:
 *    after a restore, a colleague who syncs first sends their own changes, and the changes that
 *    workstation had sent are gone with no number to show it. Only that workstation's own pushes
 *    move its own count, and it looks before each one.
 *
 * Each push answers with both counts, after its own changes: the workstation records them in the
 * transaction that marks those changes accepted, so every change it holds as accepted is under its
 * marks. Read at the top of the next cycle only, the changes of the last push were not.
 *
 * Why a count of accepted writes and not `MAX(updated_at_hlc)`: an HLC carries the clock of the
 * workstation that minted it. One station running fast leaves an HLC "in the future" on the server,
 * so a restore that drops another station's recent writes would not move the maximum — the
 * regression would be invisible exactly where it matters most. A count cannot be masked by clock
 * drift.
 *
 * Pure, and in the contract rather than in either app, for the same reason `merge.ts` is: the client
 * decides whether to keep syncing and the server decides what to report, and a divergence between
 * two implementations of "are we still talking to the same server" is itself the bug.
 */

/** What the server reports about itself, per site. */
export interface ServerIdentity {
  /** Minted once, when the site's sync state row is created. Stable across restarts. */
  siteEpoch: string
  /** Monotonic count of changes this site has ever accepted. Never decreases in normal operation. */
  acceptedChanges: number
  /**
   * The same count, for the asking workstation's changes alone. Absent from a server that predates
   * it, and from an answer that does not know which workstation asks.
   */
  deviceAcceptedChanges?: number
}

/**
 * What the workstation remembers. `maxAcceptedChanges` is a HIGH-WATER MARK, not the last value
 * seen: the check is "did the server go below anything it ever told us", and storing the latest
 * value instead would let a rollback be forgotten as soon as it was observed once.
 */
export interface RememberedServerIdentity {
  siteEpoch: string
  maxAcceptedChanges: number
  /** High-water mark of `deviceAcceptedChanges`; absent until a server first reports it. */
  maxDeviceAcceptedChanges?: number
}

export type ServerIdentityVerdict =
  /** Nothing remembered yet — adopt what the server reports. Never a divergence. */
  | 'first-contact'
  /** Same instance, no regression. */
  | 'ok'
  /**
   * Same instance, but it has fewer accepted changes than it once had, for the facility or for this
   * workstation: restored from backup.
   */
  | 'rollback'
  /** Different instance behind the same site id: wiped and re-provisioned, or the wrong host. */
  | 'replaced'
  /**
   * The server did not report an identity — it predates this check. Not proof of health, and
   * deliberately NOT proof of divergence either: see the note on the return value below.
   */
  | 'unverifiable'

/** The two verdicts that mean local data may no longer be on the server. */
export type DivergenceVerdict = Extract<ServerIdentityVerdict, 'rollback' | 'replaced'>

/**
 * A type guard rather than a boolean, so callers narrow instead of casting. The cast it replaces
 * would keep compiling if a third divergence verdict were added and forgotten here.
 */
export function isDivergence(verdict: ServerIdentityVerdict): verdict is DivergenceVerdict {
  return verdict === 'rollback' || verdict === 'replaced'
}

/**
 * Compare what the server reports against what this workstation remembers.
 *
 * `unverifiable` is the one deliberate concession to availability in an otherwise fail-closed
 * design. A server too old to report an identity is not evidence of a rollback, and
 * blocking every workstation for the length of a deployment window would cause more harm than the
 * risk it covers — ships the server and the PWA as one versioned pair, so the window is
 * short and the runbook orders "server first". The caller must still surface it: an unverifiable
 * check is a degraded state a human can see, never a silent pass.
 */
export function compareServerIdentity(
  remembered: RememberedServerIdentity | null | undefined,
  observed: Partial<ServerIdentity> | null | undefined,
): ServerIdentityVerdict {
  if (
    !observed ||
    typeof observed.siteEpoch !== 'string' ||
    observed.siteEpoch.length === 0 ||
    typeof observed.acceptedChanges !== 'number' ||
    !Number.isFinite(observed.acceptedChanges)
  ) {
    return 'unverifiable'
  }
  if (!remembered) return 'first-contact'
  if (remembered.siteEpoch !== observed.siteEpoch) return 'replaced'
  if (observed.acceptedChanges < remembered.maxAcceptedChanges) return 'rollback'
  const own = deviceCount(observed)
  return own !== undefined &&
    remembered.maxDeviceAcceptedChanges !== undefined &&
    own < remembered.maxDeviceAcceptedChanges
    ? 'rollback'
    : 'ok'
}

/** The workstation's own count, when the server gave a usable one. */
function deviceCount(observed: Partial<ServerIdentity>): number | undefined {
  const own = observed.deviceAcceptedChanges
  return typeof own === 'number' && Number.isFinite(own) ? own : undefined
}

/**
 * Fold a HEALTHY observation into what we remember.
 *
 * Returns the memory UNCHANGED on `rollback`, `replaced` and `unverifiable`. That asymmetry is the
 * safety property: adopting the new epoch on `replaced`, or the smaller count on `rollback`, would
 * clear the divergence as a side effect of merely observing it — the workstation would notice the
 * server had been replaced and, in the same breath, forget. Divergence must survive until something
 * resolves it, and resolving it is an explicit act: {@link adoptServerIdentity}.
 *
 * The count is a high-water mark rather than the latest value for the same reason.
 */
export function rememberServerIdentity(
  remembered: RememberedServerIdentity | null | undefined,
  observed: Partial<ServerIdentity> | null | undefined,
): RememberedServerIdentity | null {
  const verdict = compareServerIdentity(remembered, observed)
  if (verdict === 'first-contact') return adoptServerIdentity(observed)
  // `ok` is only reachable with a non-null memory, but narrowing cannot see that through the
  // verdict, so the guard is spelled out rather than asserted away.
  if (verdict !== 'ok' || !remembered) return remembered ?? null
  const seen = observed as ServerIdentity
  const own = deviceCount(seen)
  const ownMark = remembered.maxDeviceAcceptedChanges
  return {
    siteEpoch: remembered.siteEpoch,
    maxAcceptedChanges: Math.max(remembered.maxAcceptedChanges, seen.acceptedChanges),
    ...(own === undefined && ownMark === undefined
      ? {}
      : { maxDeviceAcceptedChanges: Math.max(ownMark ?? 0, own ?? 0) }),
  }
}

/**
 * Take the server's current identity as the new truth, discarding what came before.
 *
 * The ONLY way out of a divergence, and never automatic: call it when the divergence has actually
 * been dealt with — every local change re-pushed, or the local store deliberately discarded (the
 * demo's self-heal). Calling it to make a banner go away re-creates precisely the silent data loss
 * this module exists to expose.
 */
export function adoptServerIdentity(
  observed: Partial<ServerIdentity> | null | undefined,
): RememberedServerIdentity | null {
  if (compareServerIdentity(null, observed) === 'unverifiable') return null
  const seen = observed as ServerIdentity
  const own = deviceCount(seen)
  return {
    siteEpoch: seen.siteEpoch,
    maxAcceptedChanges: seen.acceptedChanges,
    ...(own === undefined ? {} : { maxDeviceAcceptedChanges: own }),
  }
}
