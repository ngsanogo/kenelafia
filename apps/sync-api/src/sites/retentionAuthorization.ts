/**
 * May this deployment IRREVERSIBLY destroy patient data on a retention timer?
 *
 * ## What this guards against
 *
 * Two background sweeps destroy PHI on a clock: `tombstone-phi-purge` strips the clinical content
 * of deleted records, and `offboarded-site-purge` removes an entire facility's records, imaging
 * bytes and access journal. Both read a retention window from the environment, and a default
 * window there would mean every deployment destroys data on a schedule no operator chose and no
 * lawyer ratified — `docs/compliance/retention-policy.md` states the legal minimum for these
 * categories as `TODO (legal)`, so there is no number to fall back to honestly.
 *
 * ## Why refusing is the safe direction, and keeping is not
 *
 * The two errors are not symmetric, which is the whole argument:
 *
 *  - **Keeping data too long** is a storage-limitation finding. It is visible, auditable, and
 *    remediable the day counsel supplies the number — the data is still there to act on.
 *  - **Destroying a clinical record too early** is unrecoverable, and may itself BREACH the medical
 *    record-retention duty the missing number was going to state. A clinician mis-deletes an
 *    encounter; thirty days later the content is gone; the legal duty may have required twenty years.
 *
 * So when the duration is unknown, the system must not act on a guess. That is the access rule
 * applied to destruction rather than to access: *when in doubt, refuse*.
 *
 * ## What this deliberately does NOT block
 *
 * **Art. 17 erasure at a data subject's request is untouched.** That is an explicit, lawful,
 * per-subject instruction (`erasePatientSubject`, the erasure ledger, the `subject_erased` push
 * gate) — not a timer running on an unratified constant. Blocking it would trade one compliance
 * failure for a worse one. This module is consulted only by the two TIME-BASED sweeps.
 *
 * `access-audit-purge` is also out of scope. It is a privacy CEILING on a log, not destruction of
 * the record, and it already carries a hard 90-day floor enforced by a RESTRICTIVE row-level policy
 * (`access_audit_retention_floor`) — a number backed by a security property, not by a guess.
 *
 * ## Why the check is not `NODE_ENV === 'production'`
 *
 * An environment-name check is easy to satisfy by accident: anything that is not exactly
 * `production` slips through. This function instead refuses on ABSENCE, in every environment. A
 * deployment that wants the sweep says so by configuring it — including dev and demo, where the
 * honest value is "synthetic data" rather than a silent default.
 */

/** The two windows that authorise irreversible destruction of patient data. */
export type RetentionWindowVar = 'TOMBSTONE_RETENTION_DAYS' | 'SITE_OFFBOARDING_RETENTION_DAYS'

/** Names the legal (or explicitly non-legal) source the window rests on. */
export const RETENTION_LEGAL_BASIS_VAR = 'RETENTION_LEGAL_BASIS'

/**
 * Placeholders that must never count as an answer.
 *
 * `retention-policy.md` writes the unknown durations as `TODO (legal)`, and the natural thing for a
 * hurried operator to do is paste that string into the env to make the refusal stop. Matching it
 * here means the refusal survives being copy-pasted at — which is the only way a fail-closed check
 * stays a check rather than becoming a formality.
 */
const PLACEHOLDER_BASIS = /^(todo|tbd|n\/?a|\?+|todo\s*\(legal\)|unknown|none)$/i

/** True when `basis` is empty or a pasted placeholder — shared by every destructive operator path. */
export function isPlaceholderLegalBasis(basis: string | undefined): boolean {
  const trimmed = basis?.trim()
  return !trimmed || PLACEHOLDER_BASIS.test(trimmed)
}

export type RetentionRefusal =
  /** The window itself was never set — the case every deployment was silently in. */
  | 'window_unset'
  /** Set, but not a usable non-negative number (a typo, or a unit like `30d`). */
  | 'window_invalid'
  /** No legal basis recorded beside the number. */
  | 'legal_basis_unset'
  /** A placeholder was pasted in to silence the refusal. */
  | 'legal_basis_placeholder'

export type RetentionAuthorization =
  | { authorized: true; days: number; legalBasis: string }
  | { authorized: false; reason: RetentionRefusal }

/**
 * Decides whether `windowVar` may drive a destructive sweep, given an environment.
 *
 * PURE, and takes the environment as an argument rather than reading `process.env`, so both branches
 * are reachable from a test without mutating global state — the refusal path is the one that matters
 * and it must be provable, not asserted in a comment.
 *
 * Requires TWO things, because either alone is too easy to satisfy without deciding anything:
 *
 *  1. **An explicit window.** Absence is the failure being fixed; a default would restore it.
 *  2. **A recorded legal basis.** A number with no stated source is indistinguishable from the
 *     engineer's guess this module exists to stop — and a boolean "yes I ratified it" flag would be
 *     ticked once and never revisited. Making the operator WRITE the source is what makes the claim
 *     inspectable.
 */
export function retentionPurgeAuthorization(
  env: Record<string, string | undefined>,
  windowVar: RetentionWindowVar,
): RetentionAuthorization {
  const rawWindow = env[windowVar]?.trim()
  // Blank, not just undefined: Compose turns an unset `${VAR:-}` into an EMPTY STRING, and
  // `Number('')` is 0 — which on a destruction window would read "purge everything immediately".
  // Same trap `readNonNegativeNumberEnv` was written for; restated because this is the fail-closed
  // side of it and must not depend on that helper's default-returning shape.
  if (!rawWindow) return { authorized: false, reason: 'window_unset' }

  const days = Number(rawWindow)
  if (!Number.isFinite(days) || days < 0) return { authorized: false, reason: 'window_invalid' }

  const basis = env[RETENTION_LEGAL_BASIS_VAR]?.trim()
  if (!basis) return { authorized: false, reason: 'legal_basis_unset' }
  if (PLACEHOLDER_BASIS.test(basis)) return { authorized: false, reason: 'legal_basis_placeholder' }

  return { authorized: true, days, legalBasis: basis }
}

/**
 * Operator-facing explanation of a refusal: what is missing, what it costs, and how to fix it.
 *
 * Named remedies rather than a bare code, because this text is what an operator meets in the log at
 * the moment a sweep declines to run, and "retention_purge_refused: window_unset" tells them nothing
 * they can act on (a refusal states the variable, the consequence and the remedy).
 */
export function retentionRefusalMessage(
  windowVar: RetentionWindowVar,
  reason: RetentionRefusal,
): string {
  const fix =
    `Set ${windowVar} and ${RETENTION_LEGAL_BASIS_VAR} in .env.prod, and record the same basis in ` +
    `docs/compliance/retention-policy.md.`
  switch (reason) {
    case 'window_unset':
      return `${windowVar} is not set, so no patient data will be destroyed on a timer. ${fix}`
    case 'window_invalid':
      return `${windowVar} is not a non-negative number of days, so it is refused rather than guessed. ${fix}`
    case 'legal_basis_unset':
      return `${windowVar} is set but ${RETENTION_LEGAL_BASIS_VAR} records no legal source for it. A retention window with no stated basis is an engineer's guess. ${fix}`
    case 'legal_basis_placeholder':
      return `${RETENTION_LEGAL_BASIS_VAR} still holds a placeholder, which is not a legal basis. ${fix}`
  }
}
