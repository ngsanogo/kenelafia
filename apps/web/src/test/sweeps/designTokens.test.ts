import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * ARCHITECTURAL SWEEP — every class comes from design tokens.
 * Off-token classes produce no style (palette reset in theme.css). Print/receipt files may use
 * hard-coded ink/size; nowhere else.
 */

const SRC = new URL('../..', import.meta.url).pathname

const PALETTE =
  'white|black|slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
const UTIL =
  'bg|text|border|border-[trblxyse]|ring|ring-offset|outline|fill|stroke|divide|from|to|via|accent|decoration|placeholder|caret|shadow'
const VARIANTS = String.raw`(?<![\w\-\[])(?:[\w\-\[\]&()=*>.]+:)*`

export const RULES: { id: string; pattern: RegExp; paperAllowed?: boolean }[] = [
  {
    id: 'raw palette colour',
    pattern: new RegExp(`${VARIANTS}(?:${UTIL})-(?:${PALETTE})(?:-\\d+)?(?:/\\d+)?(?![\\w-])`),
  },
  { id: 'hard-coded colour', pattern: new RegExp(`${VARIANTS}(?:${UTIL})-\\[#`), paperAllowed: true },
  {
    id: 'hard-coded size',
    pattern: new RegExp(`${VARIANTS}text-\\[(?:length:)?[\\d.]`),
    paperAllowed: true,
  },
  {
    id: 'half step',
    pattern: new RegExp(
      `${VARIANTS}-?(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|gap|gap-x|gap-y|space-x|space-y|top|bottom|left|right|inset|inset-x|inset-y|h|w|size|min-h|min-w|translate-x|translate-y)-\\d+\\.5(?![\\w])`,
    ),
  },
  { id: 'off-scale size', pattern: new RegExp(`${VARIANTS}text-(?:[3-9]xl)(?![\\w-])`) },
  {
    id: 'off-scale weight',
    pattern: new RegExp(`${VARIANTS}font-(?:thin|extralight|light|bold|extrabold|black)(?![\\w-])`),
  },
  {
    id: 'off-scale radius',
    pattern: new RegExp(`${VARIANTS}rounded(?:-[trblse]{1,2})?-(?:xl|2xl|3xl)(?![\\w-])`),
  },
  {
    id: 'off-scale shadow',
    pattern: new RegExp(`${VARIANTS}shadow-(?:sm|md|lg|xl|2xl|inner)(?![\\w-])`),
  },
  { id: 'hard-coded duration', pattern: new RegExp(`${VARIANTS}duration-\\d+(?![\\w-])`) },
  {
    id: 'truncation',
    pattern: new RegExp(`${VARIANTS}(?:truncate|line-clamp-\\d+|text-ellipsis)(?![\\w-])`),
  },
]

/** The colour roles of theme.css (plus CSS's own transparent/current/inherit). */
const COLOUR_TOKENS = new Set([
  'page',
  'surface',
  'fill',
  'fill-strong',
  'line',
  'edge',
  'ink',
  'muted',
  'accent',
  'accent-hover',
  'on-accent',
  'alert',
  'alert-soft',
  'warn',
  'warn-soft',
  'ok',
  'ok-soft',
  'scrim',
  'transparent',
  'current',
  'inherit',
])

/** Values of colour-bearing utilities that are not colours (alignment, style, width, sizes…). */
const NOT_A_COLOUR: Record<string, RegExp> = {
  text: /^(xs|sm|base|lg|xl|2xl|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|clip)$/,
  bg: /^(none|fixed|local|scroll|auto|cover|contain|center|top|bottom|left|right|repeat(-.*)?|no-repeat|clip-.*|origin-.*|blend-.*|linear-.*|radial(-.*)?|conic(-.*)?)$/,
  border: /^([xytblrse](-\d+)?|solid|dashed|dotted|double|hidden|none|collapse|separate|spacing-.*)$/,
  ring: /^(inset|offset-.*)$/,
  outline: /^(none|hidden|dashed|dotted|double|solid|offset-.*)$/,
  divide: /^([xy](-reverse)?|solid|dashed|dotted|double|none)$/,
  decoration: /^(solid|double|dotted|dashed|wavy|auto|from-font|clone|slice)$/,
  shadow: /^(overlay|none)$/,
  fill: /^(none)$/,
  stroke: /^(none)$/,
  accent: /^(auto)$/,
}

/** `bg-canvas`, `text-brand`: a colour name theme.css does not define renders nothing at all. */
const COLOUR_UTILITY = new RegExp(
  `${VARIANTS}(text|bg|border(?:-[trblxyse])?|ring(?:-offset)?|outline|fill|stroke|divide|from|to|via|accent|decoration|placeholder|caret|shadow)-([a-z][a-z0-9-]*)(?:/\\d+)?(?![\\w\\-\\[/])`,
  'g',
)

export function unknownColours(body: string): string[] {
  const found: string[] = []
  for (const m of body.matchAll(COLOUR_UTILITY)) {
    const utility = m[1].startsWith('border') ? 'border' : m[1].replace('-offset', '')
    const value = m[2]
    if (COLOUR_TOKENS.has(value) || NOT_A_COLOUR[utility]?.test(value)) continue
    // A token's own name written as data (`accent-hover` in the gallery's list of roles).
    if (COLOUR_TOKENS.has(`${m[1]}-${value}`)) continue
    found.push(m[0].trim())
  }
  return found
}

/** A string literal that reads as a list of utility classes (not a sentence, not a key). */
const CLASSY =
  /(?<![\w-])(?:[\w\-[\]&]+:)*(?:bg|text|border|gap|px|py|p|mx|my|m|mt|mb|w|h|size|rounded|items|justify|font|shadow|ring|min-h|min-w|max-w|inset|top|left|right|bottom|space-y|space-x|duration|outline|accent|divide|flex|grid|truncate|line-clamp)[-\s]/
const STRING = /`[^`]*`|'[^'\n]*'|"[^"\n]*"/g

export function offences(source: string, paper: boolean): string[] {
  const found: string[] = []
  for (const literal of source.match(STRING) ?? []) {
    const body = `${literal.slice(1, -1)} `
    if (!CLASSY.test(body)) continue
    for (const rule of RULES) {
      if (paper && rule.paperAllowed) continue
      const hit = rule.pattern.exec(body)
      if (hit) found.push(`${rule.id}: ${hit[0]}`)
    }
    if (!paper) for (const cls of unknownColours(body)) found.push(`colour outside the tokens: ${cls}`)
  }
  return found
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sources(path)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

describe('design tokens', () => {
  it('recognises each offence it is meant to refuse (the sweep can fail)', () => {
    const bad = [
      'bg-teal-500',
      'hover:text-red-700',
      'text-[#5c635e]',
      'text-[11px]',
      'py-2.5',
      'text-3xl',
      'font-bold',
      'rounded-xl',
      'shadow-sm',
      'duration-200',
      'truncate',
      'bg-canvas',
      'hover:text-brand',
      'bg-gradient-to-br',
    ]
    for (const cls of bad) expect(offences(`'flex ${cls}'`, false), cls).not.toEqual([])
    const good =
      'flex gap-2 rounded-md bg-fill px-3 py-2 text-sm font-medium text-ink hover:bg-fill-strong'
    expect(offences(`'${good}'`, false)).toEqual([])
    expect(offences(`'text-[#191d1a] text-[10px]'`, true)).toEqual([])
  })

  it('finds no off-token class in the web app', () => {
    const report = sources(SRC).flatMap((path) => {
      const rel = relative(SRC, path)
      const paper = /^reports\/Print[A-Z]\w*\.tsx$/.test(rel) || rel === 'ui/billing/BillingReceipt.tsx'
      return offences(readFileSync(path, 'utf8'), paper).map((o) => `${rel} — ${o}`)
    })
    expect(report).toEqual([])
  })
})
