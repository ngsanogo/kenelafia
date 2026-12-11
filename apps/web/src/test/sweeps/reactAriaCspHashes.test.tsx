// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { Button, Dialog, DialogTrigger, Modal, ModalOverlay } from 'react-aria-components'

/**
 * Production CSP allows React Aria inline styles by hash. Hashes come from a real render, not
 * constants — a literal in the shell script rots when the library CSS changes. `NODE_ENV=test`
 * skips inject (assert non-empty capture). Overscroll case needs a mobile-WebKit platform fake.
 */

const SCRIPT = path.resolve(import.meta.dirname, '../../../docker-entrypoint.d/50-csp.sh')

let workdir: string | null = null

/** Run the production CSP generator and return the `style-src` sources, in order. */
function styleSrcSources(): string[] {
  workdir = mkdtempSync(path.join(tmpdir(), 'csp-hashes-'))
  const out = path.join(workdir, 'csp.conf')
  execFileSync('sh', [SCRIPT], {
    env: { ...process.env, S3_PUBLIC_ENDPOINT: '', CSP_FILE: out },
    stdio: 'pipe',
  })
  const header = readFileSync(out, 'utf8')
  const directive = /(?:^|;\s*)style-src ([^;"]+)/.exec(header)?.[1]
  expect(directive, `50-csp.sh emitted no style-src directive:\n${header}`).toBeDefined()
  return (directive ?? '').trim().split(/\s+/)
}

function sha256(css: string): string {
  return `'sha256-${createHash('sha256').update(css, 'utf8').digest('base64')}'`
}

/** React Aria skips inject when `NODE_ENV === 'test'`; render under production for capture. */
function renderOutsideTestEnv(element: React.ReactElement): void {
  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    render(element)
  } finally {
    process.env.NODE_ENV = previous
  }
}

/** The CSS of every `<style>` element React Aria prepended to `document.head` during a render. */
function capturedCss(): string[] {
  return [...document.head.querySelectorAll('style')].map((style) => style.textContent ?? '')
}

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true })
  workdir = null
  // `usePress` injects once per document; clear so the second case does not capture the first.
  for (const style of document.head.querySelectorAll('style')) style.remove()
})

describe('the production CSP allows exactly the inline styles React Aria injects', () => {
  it('allows the touch-action style `usePress` puts on every pressable', () => {
    renderOutsideTestEnv(<Button>press me</Button>)

    const injected = capturedCss()
    expect(
      injected,
      'react-aria injected no style at all — this guard is measuring nothing, not passing',
    ).toHaveLength(1)
    expect(injected[0]).toContain('touch-action')

    expect(
      styleSrcSources(),
      'style-src does not allow the CSS react-aria actually injects for usePress. It is a literal in ' +
        'apps/web/docker-entrypoint.d/50-csp.sh and react-aria has changed it: replace the press hash ' +
        `with ${sha256(injected[0] ?? '')}. Leaving it stale costs the touch-action rule on every ` +
        'button — a double tap zooms instead of clicking, and only a tablet shows it.',
    ).toContain(sha256(injected[0] ?? ''))
  })

  it('allows the overscroll style `usePreventScroll` puts under a modal on mobile WebKit', () => {
    // Injection only on mobile WebKit — fake iPad so desktop Chromium still exercises it.
    Object.defineProperty(window.navigator, 'platform', { value: 'iPad', configurable: true })
    Object.defineProperty(window.navigator, 'maxTouchPoints', { value: 5, configurable: true })

    renderOutsideTestEnv(
      <DialogTrigger defaultOpen>
        <Button>open</Button>
        <ModalOverlay>
          <Modal>
            <Dialog>a modal holds the page still behind it</Dialog>
          </Modal>
        </ModalOverlay>
      </DialogTrigger>,
    )

    const injected = capturedCss().filter((css) => css.includes('overscroll-behavior'))
    expect(
      injected,
      'react-aria injected no overscroll style — either the platform fake stopped reading as iOS, or ' +
        'usePreventScroll changed. Until this captures something again, the modal hash is unverified.',
    ).toHaveLength(1)

    expect(
      styleSrcSources(),
      'style-src does not allow the CSS react-aria actually injects for usePreventScroll: replace the ' +
        `modal hash in apps/web/docker-entrypoint.d/50-csp.sh with ${sha256(injected[0] ?? '')}. ` +
        'Stale, it lets the page behind an open modal scroll on iPadOS.',
    ).toContain(sha256(injected[0] ?? ''))
  })

  it('allows nothing else — no keyword, and no hash whose origin nobody can name', () => {
    const sources = styleSrcSources()

    expect(sources[0], 'style-src must still serve the bundle stylesheets from the app origin').toBe(
      "'self'",
    )
    expect(
      sources.filter((source) => source.startsWith("'unsafe-")),
      "style-src re-admits an 'unsafe-' keyword, which makes every hash beside it decoration: CSP " +
        'ignores hashes only when the keyword wins, and an injected <style> is allowed again.',
    ).toEqual([])
    expect(
      sources.filter((source) => source.startsWith("'sha256-")),
      'style-src carries a number of hashes this test cannot account for. Each one admits a specific ' +
        'stylesheet: add the case that renders whatever injects it, or remove the hash.',
    ).toHaveLength(2)
    expect(sources).toHaveLength(3)
  })
})
