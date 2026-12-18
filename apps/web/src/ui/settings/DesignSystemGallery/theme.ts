import { S, fmt } from '@/i18n'

/** Re-render when the theme flips (`html.dark` / `html.light`), whoever flipped it. */
export function subscribeToTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}

export const themeClass = () => document.documentElement.className

/** The value of a CSS custom property on the root, as written in the theme ('' when unknown). */
export function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
}

/** A `rem` or `px` length in pixels, or `null` when it cannot be read. */
export function lengthPx(value: string): number | null {
  const n = Number.parseFloat(value)
  if (!Number.isFinite(n)) return null
  if (value.endsWith('px')) return n
  if (!value.endsWith('rem')) return null
  return n * Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
}

export const DASH = '—'

export function pxLabel(value: string): string {
  const px = lengthPx(value)
  return px === null ? DASH : fmt(S.designGallery.px, { n: Math.round(px * 10) / 10 })
}

/** A CSS time (`180ms`, `0.18s`) in milliseconds, or `null` when it cannot be read. */
export function durationMs(value: string): number | null {
  const n = Number.parseFloat(value)
  if (!Number.isFinite(n)) return null
  if (value.endsWith('ms')) return n
  return value.endsWith('s') ? Math.round(n * 1000) : null
}
