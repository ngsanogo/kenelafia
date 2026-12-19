/**
 * WCAG 2.2 contrast for the design-system gallery. Ratios come from live CSS custom properties of
 * the theme on screen, not a copied palette.
 */

export type Rgb = readonly [number, number, number]

/**
 * Opaque `#rgb` / `#rrggbb` / `rgb(...)` as 0–255 channels. Transparent colours (e.g. scrim) and
 * unrecognised strings return `null` — contrast depends on what is underneath.
 */
export function parseColor(value: string): Rgb | null {
  const text = value.trim().toLowerCase()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
    return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(text)?.[1]
  if (!fn) return null
  const parts = fn.split(/[\s,/]+/).filter(Boolean)
  if (parts.length < 3 || parts.length > 4) return null
  if (parts.length === 4) {
    const alpha = parts[3].endsWith('%')
      ? Number.parseFloat(parts[3]) / 100
      : Number.parseFloat(parts[3])
    if (!(alpha >= 1)) return null
  }
  const channels = parts.slice(0, 3).map(Number)
  return channels.every((c) => Number.isFinite(c) && c >= 0 && c <= 255)
    ? (channels as unknown as Rgb)
    : null
}

/** Relative luminance (WCAG 2.2, sRGB). */
function relativeLuminance([r, g, b]: Rgb): number {
  const linear = (channel: number) => {
    const c = channel / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** Contrast ratio between two colours, from 1 (none) to 21 (black on white). Order does not matter. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}
