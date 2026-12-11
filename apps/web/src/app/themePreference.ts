/**
 * Light / dark / system on the workstation (tokens in `packages/config/tailwind/`). Default light
 * so public home and clinical doors match Register paper.
 */

export type ThemePreference = 'system' | 'light' | 'dark'

const STORAGE_KEY = 'kenelafia:color-scheme'

export function readThemePreference(): ThemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    /* private browsing */
  }
  return 'light'
}

export function writeThemePreference(value: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, value)
  } catch {
    /* ignore */
  }
  applyThemePreference(value)
}

export function applyThemePreference(preference: ThemePreference = readThemePreference()): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const dark =
    preference === 'dark' ||
    (preference === 'system' &&
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches)
  root.classList.toggle('dark', dark)
  root.classList.toggle('light', !dark)
  root.style.colorScheme = dark ? 'dark' : 'light'
}

/** Re-applies when the OS scheme changes while preference is `system`. */
export function watchThemePreference(): () => void {
  applyThemePreference()
  if (typeof window === 'undefined') return () => undefined
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    if (readThemePreference() === 'system') applyThemePreference('system')
  }
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}
