import {
  type Permission,
  assertPermissionForContext,
  type PermissionContext,
} from '@kenelafia/api-contract'

/**
 * Read authorization for repository reads (RBAC, §5 least privilege).
 *
 * Fail-closed by construction: a guard with no scope refuses every read, rather than defaulting to
 * open. `App` only sets a context once the session carries a DEK, so a station whose vault is not
 * yet provisioned (a supported state — migration window) must not fall back to reading everything;
 * and a guard left unwired fails loudly instead of passing silently as if it were wired.
 *
 * Scope of this control — read this before trusting it. This runs in the browser, where the
 * signed-in user holds the decryption key and can open devtools. It is therefore an advisory
 * control: it enforces need-to-know for honest users and keeps the UI from over-fetching. It is
 * not a boundary against a hostile signed-in user. The real boundary is the server (PostgreSQL RLS
 * + role resolved server-side per request).
 */
export type ReadScope =
  /** A signed-in user reading on their own behalf — their role decides. */
  | { kind: 'session'; ctx: PermissionContext }
  /**
   * The application reading on nobody's behalf: the sign-in screen listing accounts, the sync
   * engine draining the outbox, the de-identification pipeline building a pseudonymized export.
   *
   * PostgreSQL's SECURITY DEFINER equivalent, and deliberately shaped like one: `permits` lists
   * the exact permissions granted — never a blanket bypass — and `reason` is mandatory so every
   * elevation is greppable and has to justify itself in review.
   */
  | { kind: 'system'; reason: string; permits: readonly Permission[] }
  /**
   * Tests that are not exercising authorization. Kept a distinct kind rather than reusing
   * `system` so that `grep "kind: 'open'"` over `src/` outside tests must return nothing.
   */
  | { kind: 'open'; reason: string }

/** Refusal raised by the guard itself (no user to blame — the scope simply does not permit it). */
export class ReadForbiddenError extends Error {
  readonly code = 'READ_FORBIDDEN'
  constructor(
    readonly permission: Permission,
    detail: string,
  ) {
    super(`Read not authorized (permission: ${permission}) — ${detail}.`)
    this.name = 'ReadForbiddenError'
  }
}

/**
 * What the sign-in screen needs before anyone is signed in, and nothing else: capping it at
 * `admin:users` means booting never implies opening the record.
 */
export const SIGN_IN_SCOPE: ReadScope = {
  kind: 'system',
  reason: 'sign-in screen: list the accounts of this station',
  permits: ['admin:users'],
}

type SystemScope = Extract<ReadScope, { kind: 'system' }>

export class ReadGuard {
  /** Who is reading right now: the session, the sign-in screen, the opening database. */
  private base: ReadScope | null = null
  /** Elevations in force, innermost last. Additive — see `runAsSystem`. */
  private elevations: SystemScope[] = []

  set(scope: ReadScope | null): void {
    this.base = scope
  }

  /** Current scope — for diagnostics and tests; never to decide authorization outside `assert`. */
  current(): ReadScope | null {
    return this.elevations.at(-1) ?? this.base
  }

  /**
   * Runs `fn` with `scope`'s permissions added to whatever the base scope already allows — for
   * background work the user does not drive (sync, backup export, de-identification).
   *
   * Additive, not replacing: a single mutable field would let a concurrent read, judged while `fn`
   * awaits, see only the background job's narrow `permits` instead of the signed-in user's own.
   * `backup.coverage.test.ts` keeps each elevation's `permits` honest. Nesting is a stack: every
   * elevation still in force grants.
   */
  async runAsSystem<T>(scope: SystemScope, fn: () => Promise<T>): Promise<T> {
    this.elevations.push(scope)
    try {
      return await fn()
    } finally {
      // Pop this elevation by identity, not blindly by depth: an interleaved elevation that
      // started later and has not finished must survive our exit.
      const at = this.elevations.lastIndexOf(scope)
      if (at !== -1) this.elevations.splice(at, 1)
    }
  }

  assert(permission: Permission): void {
    if (this.elevations.some((scope) => scope.permits.includes(permission))) return

    const base = this.base
    if (base == null) {
      const innermost = this.elevations.at(-1)
      throw new ReadForbiddenError(
        permission,
        innermost ? `outside system scope "${innermost.reason}"` : 'no session open',
      )
    }
    switch (base.kind) {
      case 'session':
        assertPermissionForContext(base.ctx, permission)
        return
      case 'system':
        if (!base.permits.includes(permission)) {
          throw new ReadForbiddenError(permission, `outside system scope "${base.reason}"`)
        }
        return
      case 'open':
        return
    }
  }
}
