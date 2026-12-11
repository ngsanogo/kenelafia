import { onTelemetryEvent, type TelemetryEvent } from '@/core/observability'
import type { KenelafiaDB } from '@/repo/db/schema'
import { SINGLETON, type TelemetryRecentSingleton } from '@kenelafia/domain/identity'
import { purgeOldTelemetry, recordTelemetry } from './store'
import { openTelemetrySession } from './session'

/** Connects the telemetry seam to local storage. */

/** How many failures the local diagnostic buffer keeps. Enough to see a sequence, not a log. */
const TELEMETRY_RECENT_MAX = 20

/** Codes worth keeping in order. Failures only — see `TelemetryRecentSingleton`. */
function isFailure(code: string): boolean {
  return code.startsWith('error.') || code.endsWith('_failed') || code === 'app.unclean_restart'
}

/**
 * Local write failures, counted in memory.
 * IndexedDB cannot record its own refusal, so a counter is the honest option — never a bare `catch {}`.
 */
let localWriteFailures = 0
export function telemetryWriteFailures(): number {
  return localWriteFailures
}

async function appendRecent(db: KenelafiaDB, ev: TelemetryEvent): Promise<void> {
  const current = (await db.singletons.get(SINGLETON.telemetryRecent)) as
    TelemetryRecentSingleton | undefined
  const events = [
    ...(current?.events ?? []),
    { at: ev.at, code: ev.code, module: ev.module, errorName: ev.errorName },
  ].slice(-TELEMETRY_RECENT_MAX)
  await db.singletons.put({ key: SINGLETON.telemetryRecent, events } satisfies TelemetryRecentSingleton)
}

export async function readRecentFailures(db: KenelafiaDB): Promise<TelemetryRecentSingleton['events']> {
  const row = (await db.singletons.get(SINGLETON.telemetryRecent)) as
    TelemetryRecentSingleton | undefined
  return row?.events ?? []
}

let unsubscribe: (() => void) | null = null

/**
 * Start collecting. Idempotent — a second call replaces the previous subscription.
 * Also purges past `TELEMETRY_RETENTION_DAYS` once per start (DPIA R9): offline stations never sync.
 */
export async function installTelemetry(db: KenelafiaDB): Promise<void> {
  try {
    await purgeOldTelemetry(db)
  } catch {
    localWriteFailures += 1
  }
  unsubscribe?.()
  unsubscribe = onTelemetryEvent((ev) => {
    // Must never throw or block on the crash path: fire-and-forget; failures are counted.
    void (async () => {
      try {
        await recordTelemetry(db, ev)
        if (isFailure(ev.code)) await appendRecent(db, ev)
      } catch {
        localWriteFailures += 1
      }
    })()
  })
  await openTelemetrySession(db)
}

export function uninstallTelemetry(): void {
  unsubscribe?.()
  unsubscribe = null
}
