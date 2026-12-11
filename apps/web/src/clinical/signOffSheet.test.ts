import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { THRESHOLDS } from './cpnContent'
import { checkPlausibility, NUMERIC_BOUNDS, PEDIATRIC_NUMERIC_OVERRIDES } from './plausibility'

/**
 * Pins `docs/clinical-thresholds-to-validate.md` plausibility tables to `plausibility.ts` and the
 * signed pack — agreement with the sheet, not clinical correctness.
 */

const SHEET = readFileSync(
  fileURLToPath(new URL('../../../../docs/clinical-thresholds-to-validate.md', import.meta.url)),
  'utf8',
)

/** The rows of the first Markdown table whose header line is `header`, after `from`. */
function tableRows(header: string, from = 0): string[][] {
  const lines = SHEET.slice(SHEET.indexOf(header, from)).split('\n')
  expect(lines[0], `table "${header}" not found`).toBe(header)
  const rows: string[][] = []
  for (const line of lines.slice(2)) {
    if (!line.startsWith('|')) break
    rows.push(
      line
        .slice(1, -1)
        .split('|')
        .map((cell) => cell.trim()),
    )
  }
  return rows
}

/** The effect a row states, read from its first word with the Markdown emphasis stripped. */
function effectOf(cell: string): string {
  return cell.replace(/\*/g, '').split(/\s+/)[0]
}

function frNumber(cell: string): number {
  return Number(cell.replace(',', '.'))
}

/** `\`poids\` (adulte)` → `{ code: 'poids', qualifier: 'adulte' }`. */
function measure(cell: string): { code: string; qualifier?: string } {
  const m = /^`([^`]+)`(?:\s*\(([^)]+)\))?$/.exec(cell)
  expect(m, `unreadable measure cell: ${cell}`).not.toBeNull()
  return { code: m![1], qualifier: m![2] }
}

const BOUNDS_HEADER = '| Mesure | Minimum | Maximum | Effet hors borne |'
const PEDIATRIC_HEADING = '### Bornes pédiatriques'

describe('clinical-thresholds-to-validate.md §1 — input plausibility bounds', () => {
  const rows = tableRows(BOUNDS_HEADER)
  const plausible = rows.filter((r) => measure(r[0]).qualifier !== 'impossible')
  const impossible = rows.filter((r) => measure(r[0]).qualifier === 'impossible')

  it('lists every adult bound the code enforces, and no other', () => {
    expect(plausible.map((r) => measure(r[0]).code).sort()).toEqual(Object.keys(NUMERIC_BOUNDS).sort())
  })

  it.each(plausible.map((r) => [measure(r[0]).code, r] as const))(
    '%s: the sheet states the enforced range and effect',
    (code, [, min, max, effect]) => {
      const b = NUMERIC_BOUNDS[code]
      expect(frNumber(min)).toBe(b.min)
      expect(frNumber(max)).toBe(b.max)
      expect(effectOf(effect)).toBe(b.hard === true ? 'confirmation' : 'avertissement')
    },
  )

  it('states the one refusal the code applies, at the envelope it applies', () => {
    expect(impossible).toHaveLength(1)
    const [cell, minCell, maxCell, effect] = impossible[0]
    const { code } = measure(cell)
    const min = frNumber(minCell)
    const max = frNumber(maxCell)
    expect(effectOf(effect)).toBe('refus')
    const refused = (v: number) => checkPlausibility({ [code]: v }).some((i) => i.refused === true)
    expect(refused(min - 0.5)).toBe(true)
    expect(refused(min)).toBe(false)
    expect(refused(max)).toBe(false)
    expect(refused(max + 0.5)).toBe(true)
  })

  it('lists the paediatric overrides exactly', () => {
    const pediatric = tableRows(BOUNDS_HEADER, SHEET.indexOf(PEDIATRIC_HEADING))
    expect(pediatric.map((r) => measure(r[0]).code).sort()).toEqual(
      Object.keys(PEDIATRIC_NUMERIC_OVERRIDES).sort(),
    )
    for (const [cell, min, max] of pediatric) {
      const b = PEDIATRIC_NUMERIC_OVERRIDES[measure(cell).code]
      expect(frNumber(min)).toBe(b.min)
      expect(frNumber(max)).toBe(b.max)
    }
  })
})

describe('clinical-thresholds-to-validate.md §2 — clinical alert thresholds', () => {
  it('reproduces the signed pack row for row, word for word', () => {
    const rows = tableRows('| Mesure | Niveau | Règle | Source revendiquée |')
    expect(rows).toEqual(THRESHOLDS.map((t) => [`\`${t.conceptCode}\``, t.level, t.rule, t.source]))
  })
})
