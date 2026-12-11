import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { ModuleScreenProps } from '../modules/contract'

/**
 * Lazy loading with network retries: wraps `React.lazy` + dynamic `import()` to re-attempt failed
 * chunk loads (transient 2G dropouts). Returns a lazy component like `React.lazy` would. A chunk
 * `import()` that fails on a 2G blip must not break navigation; we retry a few times with increasing
 * delay BEFORE giving up.
 *
 * Why this is needed: `React.lazy` handles ONLY waiting (Suspense), not failure — a rejection
 * bubbles to the ErrorBoundary. Without retry, the slightest transient outage during first access to a
 * module (before the service worker controls the page and serves chunks from precache) breaks opening
 * that module. This wrapper absorbs those transient outages transparently; the Workspace-local
 * ErrorBoundary remains the net for a DEFINITIVE failure (see `Workspace`).
 */
export interface RetryOptions {
  /** Retry count AFTER the 1st attempt (total = retries + 1). Default 3. */
  retries?: number
  /** Base delay (ms); exponential back-off: base, base×2, base×4… Default 400. */
  baseDelayMs?: number
}

/** Non-blocking wait (setTimeout). Isolated for replacement/testing (0 delay in tests). */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Runs `factory` retrying on failure (exponential back-off). PURE function, no React →
 * testable in isolation. Rethrows the LAST error if all attempts fail (no swallowed errors).
 */
export async function retryImport<T>(
  factory: () => Promise<T>,
  { retries = 3, baseDelayMs = 400 }: RetryOptions = {},
): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await factory()
    } catch (error) {
      lastError = error
      if (attempt < retries) await delay(baseDelayMs * 2 ** attempt)
    }
  }
  throw lastError
}

/**
 * Like `React.lazy`, but chunk loading is retried (see `retryImport`). Use instead of `lazy` to load a
 * module screen on demand. Type fixed to `ModuleScreenProps` (only real use = registry screen);
 * back-off stays internal.
 */
export function lazyWithRetry(
  factory: () => Promise<{ default: ComponentType<ModuleScreenProps> }>,
  options?: RetryOptions,
): LazyExoticComponent<ComponentType<ModuleScreenProps>> {
  return lazy(() => retryImport(factory, options))
}
