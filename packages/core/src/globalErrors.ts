/**
 * Global async error hooks — prevents silent stale UI on unhandled rejections, and is the
 * only place a crash outside React's tree gets recorded at all.
 *
 * ⚠️ `event.message` is NEVER forwarded. A script error message routinely quotes the value
 * that broke, and in this product that value is patient data — the repo's own exceptions
 * (`EntityNotFoundError`, `StaleWriteError`, `SealedRecordLockedError`) interpolate entity
 * UUIDs, which join straight back to `entities.id` on the server. Only the exception NAME
 * travels, and only after being bucketed onto a closed allowlist — on BOTH paths out of this
 * module: `reportEvent` buckets inside `observability.ts`, and {@link RuntimeErrorNotice} buckets
 * here, at the `publish` call. Same rule the server already follows in
 * `apps/sync-api/src/runtime/observability.ts` (`errorName`).
 */

import { toErrorNameBucket, type ErrorNameBucket } from '@kenelafia/api-contract'
import { reportEvent } from './observability'

export interface RuntimeErrorNotice {
  /** Closed telemetry code that triggered the notice. */
  code: 'error.rejection' | 'error.unhandled'
  /**
   * Bucketed exception name — never a free message, and never a raw `err.name` either. Typed as
   * the closed {@link ErrorNameBucket} union rather than `string`, so a raw name cannot compile
   * into it: an exception name like `TraoreAwaNotFoundError` is short, alphanumeric and looks like
   * every other error name in the repo, exactly the case a reviewer would wave through
   * (`apps/web/src/telemetry/noPhi.test.ts` throws precisely that).
   */
  errorName?: ErrorNameBucket
  at: string
}

const noticeListeners = new Set<(notice: RuntimeErrorNotice | null) => void>()
let lastNotice: RuntimeErrorNotice | null = null
let installed = false

export function onRuntimeErrorNotice(listener: (notice: RuntimeErrorNotice | null) => void): () => void {
  noticeListeners.add(listener)
  listener(lastNotice)
  return () => noticeListeners.delete(listener)
}

export function dismissRuntimeErrorNotice(): void {
  lastNotice = null
  for (const l of noticeListeners) l(null)
}

function publish(notice: RuntimeErrorNotice): void {
  lastNotice = notice
  for (const l of noticeListeners) l(notice)
}

export function installGlobalErrorHandlers(): void {
  if (installed || typeof window === 'undefined') return
  installed = true

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    const errorName = reason instanceof Error ? reason.name : undefined
    reportEvent('error.rejection', { errorName })
    publish({
      code: 'error.rejection',
      errorName: toErrorNameBucket(errorName),
      at: new Date().toISOString(),
    })
  })

  window.addEventListener('error', (event) => {
    const errorName = event.error instanceof Error ? event.error.name : undefined
    reportEvent('error.unhandled', { errorName })
    publish({
      code: 'error.unhandled',
      errorName: toErrorNameBucket(errorName),
      at: new Date().toISOString(),
    })
  })
}
