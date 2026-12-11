import type { NavigationKind } from '@kenelafia/api-contract'
import { reportEvent } from '@/core/observability'
import { nowIso } from '@/core/clock'
import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type TelemetrySessionSingleton } from '@kenelafia/domain/identity'
import { durationBucket } from './row'

/**
 * Tab session lifecycle. An unclean restart is inferred from absence: previous session never set
 * `cleanExit` (no goodbye) — the browser cannot report a power cut / crash directly.
 */

/**
 * Heartbeat interval. Slow on purpose: `chromeTransactionDurability: 'strict'` fsyncs every write;
 * a short interval would hammer low-end Android flash on the clinical DB. Fine enough to bucket duration only.
 */
const TELEMETRY_HEARTBEAT_MS = 60_000

let installed = false

/** How the document was entered. Fallback only — see `openTelemetrySession`. */
function navigationKind(): NavigationKind {
  if (typeof performance === 'undefined') return 'unknown'
  const [nav] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
  if (!nav) return 'unknown'
  if (nav.type === 'reload' || nav.type === 'navigate' || nav.type === 'back_forward') {
    return nav.type
  }
  return 'unknown'
}

/**
 * Read the previous session, report what it says, and open a fresh one.
 * `navigationKind()` is a FALLBACK only — `reload` covers F5, ErrorBoundary, and SW update.
 */
export async function openTelemetrySession(db: KenelafiaDB): Promise<void> {
  // React StrictMode double-invokes effects: without this guard a boot is counted twice.
  if (installed) return
  installed = true

  const previous = (await db.singletons.get(SINGLETON.telemetrySession)) as
    TelemetrySessionSingleton | undefined

  if (previous && !previous.cleanExit) {
    // No goodbye: crash, OS kill, or power cut. Duration buckets startup vs long-run death.
    const ran = Date.parse(previous.lastHeartbeatAt) - Date.parse(previous.startedAt)
    reportEvent('app.unclean_restart', {
      duration: durationBucket(Number.isFinite(ran) && ran > 0 ? ran : 0),
    })
  }

  reportEvent('app.start', { navigation: navigationKind() })

  const at = nowIso()
  await db.singletons.put({
    key: SINGLETON.telemetrySession,
    startedAt: at,
    lastHeartbeatAt: at,
    cleanExit: false,
  } satisfies TelemetrySessionSingleton)

  installSessionListeners(db)
}

function installSessionListeners(db: KenelafiaDB): void {
  if (typeof window === 'undefined') return

  /**
   * `pagehide`, not `beforeunload`: on Android the latter does not fire when the system kills the
   * tab, so every backgrounded tab would look like an outage.
   */
  window.addEventListener('pagehide', () => {
    if (db.isOpen()) void markCleanExit(db)
  })

  // Demo bootstrap may close this DB; a heartbeat into a closed DB becomes an unexpected screen error.
  const beat = setInterval(() => {
    if (!db.isOpen()) {
      clearInterval(beat)
      return
    }
    if (document.visibilityState !== 'visible') return
    void heartbeat(db)
  }, TELEMETRY_HEARTBEAT_MS)
  // Never keeps a Node/test process alive.
  if (typeof beat === 'object' && 'unref' in beat) (beat as { unref: () => void }).unref()
}

async function patchSession(db: KenelafiaDB, patch: Partial<TelemetrySessionSingleton>): Promise<void> {
  const current = (await db.singletons.get(SINGLETON.telemetrySession)) as
    TelemetrySessionSingleton | undefined
  if (!current) return
  await db.singletons.put({ ...current, ...patch })
}

async function heartbeat(db: KenelafiaDB): Promise<void> {
  await patchSession(db, { lastHeartbeatAt: nowIso() })
}

export async function markCleanExit(db: KenelafiaDB): Promise<void> {
  await patchSession(db, { cleanExit: true, lastHeartbeatAt: nowIso() })
}

/** Test seam: the module-level guard would otherwise leak across suites. */
export function resetTelemetrySessionGuard(): void {
  installed = false
}
