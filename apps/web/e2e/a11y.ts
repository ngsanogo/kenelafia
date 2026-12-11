/**
 * Injects axe via a CSP-safe route fulfill, then runs WCAG 2.x A/AA with color-contrast —
 * unlike the jsdom unit suite. axe-core is MPL-2.0.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Page } from '@playwright/test'

const require = createRequire(import.meta.url)
const AXE_SOURCE = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')

export type AxeViolation = {
  id: string
  impact: string | null
  description: string
  nodes: number
  samples?: string[]
}

export async function runAxe(page: Page): Promise<AxeViolation[]> {
  await page.route('**/__e2e_axe.min.js', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/javascript',
      body: AXE_SOURCE,
    })
  })
  const origin = new URL(page.url()).origin
  await page.addScriptTag({ url: `${origin}/__e2e_axe.min.js` })
  const violations = await page.evaluate(async () => {
    type AxeRun = {
      run: (
        context: Document,
        options: { runOnly: { type: string; values: string[] } },
      ) => Promise<{
        violations: Array<{
          id: string
          impact: string | null
          description: string
          nodes: unknown[]
        }>
      }>
    }
    const axe = (window as unknown as { axe: AxeRun }).axe
    const results = await axe.run(document, {
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      },
    })
    return results.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      description: v.description,
      nodes: v.nodes.length,
      samples: v.nodes.slice(0, 3).map((n) => {
        const node = n as { html?: string; target?: string[] }
        return `${(node.target ?? []).join(', ')} :: ${(node.html ?? '').slice(0, 180)}`
      }),
    }))
  })
  return violations
}

export function formatAxeViolations(violations: AxeViolation[]): string {
  return violations
    .map((v) => {
      const head = `${v.id} (${v.impact}): ${v.description} ×${v.nodes}`
      const samples = v.samples?.length ? `\n    ${v.samples.join('\n    ')}` : ''
      return head + samples
    })
    .join('\n')
}
