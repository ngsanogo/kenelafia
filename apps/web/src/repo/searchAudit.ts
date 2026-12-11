import type { KenelafiaDB } from '@/repo/db/schema'
import type { KeyProvider } from './keyProvider'
import { logAccessBestEffort, type AccessActor } from './accessLog'

/**
 * Coalescing sink for `search` access events.
 *
 * Patient search runs on every keystroke across many screens, so a raw one-event-per-call trace
 * would drown the audit log. One event per burst is what an investigator actually needs: *this
 * user was browsing identities around this time*, not every prefix typed on the way.
 *
 * The query is never recorded: a search string is itself patient data, usually a name. The event
 * carries who, when and the fact, and nothing else.
 */

/** Events closer together than this belong to the same burst. One minute of typing is one search. */
const BURST_WINDOW_MS = 60_000

export interface SearchAuditSink {
  /** Call on every search; emits at most one event per burst. */
  record: () => void
  /** Forget the burst state (logout, workstation lock). */
  reset: () => void
}

export function createSearchAuditSink(
  db: KenelafiaDB,
  actor: AccessActor,
  keyProvider: KeyProvider,
  now: () => number = () => Date.now(),
): SearchAuditSink {
  let lastAt = 0
  return {
    record: () => {
      const at = now()
      if (at - lastAt < BURST_WINDOW_MS) return
      lastAt = at
      void logAccessBestEffort(
        db,
        {
          actor,
          action: 'search',
          targetType: 'Patient',
          // No targetId or query: a search isn't access to one record, and the query itself is PHI.
        },
        keyProvider,
      )
    },
    reset: () => {
      lastAt = 0
    },
  }
}
