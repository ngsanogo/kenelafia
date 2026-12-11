/**
 * First code a page runs: load the app; on failure reload once, then show a plain-DOM message
 * (React/i18n may be what failed). Styles via CSSOM — CSP forbids style attributes.
 */
import { BOOT_TEXT } from '@kenelafia/i18n/boot'
import { FALLBACK_LOCALE, readStoredLocale, type LocaleId } from '@kenelafia/i18n/locale'

/** When this tab last auto-reloaded — persistent failure stops at the message. */
export const BOOT_RETRY_KEY = 'kenelafia.boot-retry'
/** Second failure within this window is the same outage. */
export const BOOT_RETRY_WINDOW_MS = 60_000

export interface BootDeps {
  reload: () => void
  now: () => number
  /** `null` when storage is refused — no auto-reload (could loop). */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
  root: HTMLElement | null
  locale: () => LocaleId
}

function sessionStorageOrNull(): BootDeps['storage'] {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function localeOrFallback(): LocaleId {
  try {
    return readStoredLocale()
  } catch {
    return FALLBACK_LOCALE
  }
}

const browserDeps = (): BootDeps => ({
  reload: () => window.location.reload(),
  now: () => Date.now(),
  storage: sessionStorageOrNull(),
  root: document.getElementById('root'),
  locale: localeOrFallback,
})

export async function boot(load: () => Promise<unknown>, deps: BootDeps = browserDeps()): Promise<void> {
  try {
    await load()
    // Success clears the retry stamp so a later outage earns its own reload.
    deps.storage?.removeItem(BOOT_RETRY_KEY)
  } catch {
    const last = Number(deps.storage?.getItem(BOOT_RETRY_KEY) ?? Number.NaN)
    const retriedLately = Number.isFinite(last) && deps.now() - last < BOOT_RETRY_WINDOW_MS
    if (deps.storage && !retriedLately) {
      deps.storage.setItem(BOOT_RETRY_KEY, String(deps.now()))
      deps.reload()
      return
    }
    showFailure(deps)
  }
}

function showFailure(deps: BootDeps): void {
  const root = deps.root
  if (!root) return
  const text = BOOT_TEXT[deps.locale()]
  const box = document.createElement('main')
  Object.assign(box.style, {
    maxWidth: '28rem',
    margin: '20vh auto 0',
    padding: '0 1rem',
    fontFamily: 'system-ui',
    fontSize: '1rem',
    lineHeight: '1.5',
  })
  const message = document.createElement('p')
  message.setAttribute('role', 'alert')
  message.textContent = text.failed
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = text.retry
  Object.assign(retry.style, { marginTop: '1rem', minHeight: '2.75rem', padding: '0 1.25rem' })
  retry.addEventListener('click', () => {
    deps.storage?.removeItem(BOOT_RETRY_KEY)
    deps.reload()
  })
  box.append(message, retry)
  root.replaceChildren(box)
}
