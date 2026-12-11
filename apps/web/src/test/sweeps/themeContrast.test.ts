import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * WCAG 2.2 AA on theme tokens (light and dark): text 4.5:1 (SC 1.4.3), control marks 3:1 (SC 1.4.11).
 */

const THEME = new URL('../../../../../packages/config/tailwind/theme.css', import.meta.url)
const css = readFileSync(THEME, 'utf8')
const darkStart = css.indexOf('html.dark')

function tokens(block: string): Record<string, string> {
  return Object.fromEntries(
    [...block.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]),
  )
}

const light = tokens(css.slice(0, darkStart))
const dark = { ...light, ...tokens(css.slice(darkStart)) }

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

/** Text drawn on a background: [text token, background token]. */
const TEXT: [string, string][] = [
  ...['page', 'surface', 'fill', 'fill-strong', 'alert-soft', 'warn-soft', 'ok-soft'].map(
    (bg): [string, string] => ['ink', bg],
  ),
  ...['page', 'surface', 'fill', 'fill-strong'].map((bg): [string, string] => ['muted', bg]),
  ['on-accent', 'accent'],
  ['on-accent', 'accent-hover'],
  ['alert', 'page'],
  ['alert', 'surface'],
  ['alert', 'fill'],
  ['alert', 'alert-soft'],
  ['warn', 'page'],
  ['warn', 'fill-strong'],
  ['warn', 'warn-soft'],
  ['ok', 'page'],
  ['ok', 'ok-soft'],
  // Chosen chips, toasts and the danger button write the page colour on a solid fill.
  ['page', 'ink'],
  ['page', 'alert'],
]

/** What identifies a control against its background: [mark token, background token]. */
const UI: [string, string][] = [
  ['edge', 'page'],
  ['edge', 'fill'],
  ['edge', 'fill-strong'],
  ['ink', 'page'],
  ['ink', 'fill'],
  ['accent', 'page'],
]

describe('theme contrast (WCAG 2.2 AA)', () => {
  it('computes the reference ratios (the check can fail)', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5)
  })

  for (const [name, theme] of [
    ['light', light],
    ['dark', dark],
  ] as const) {
    it(`${name}: every token pair is defined`, () => {
      for (const [a, b] of [...TEXT, ...UI]) {
        expect(theme[a], `${name} --color-${a}`).toMatch(/^#/)
        expect(theme[b], `${name} --color-${b}`).toMatch(/^#/)
      }
    })

    it(`${name}: text holds 4.5:1 and control marks 3:1`, () => {
      const failures = [
        ...TEXT.filter(([a, b]) => contrast(theme[a], theme[b]) < 4.5).map(([a, b]) => `${a} on ${b}`),
        ...UI.filter(([a, b]) => contrast(theme[a], theme[b]) < 3).map(([a, b]) => `${a} against ${b}`),
      ].map((pair) => `${pair} (${name})`)
      expect(failures).toEqual([])
    })
  }
})
