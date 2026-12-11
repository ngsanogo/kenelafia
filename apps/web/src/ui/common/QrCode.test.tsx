// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { encode } from 'uqr'
import { QrCode } from './QrCode'

afterEach(() => cleanup())

const URL_FIXTURE =
  'otpauth://totp/Kenelafia%3Aawa.traore?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Kenelafia&algorithm=SHA1&digits=6&period=30'

/** The dark modules a path draws, read back from its `M x y` squares. */
function darkModules(d: string): Set<string> {
  return new Set([...d.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => `${m[1]},${m[2]}`))
}

describe('QrCode', () => {
  it('draws exactly the matrix the encoder computed, as SVG elements', () => {
    const { container } = render(<QrCode value={URL_FIXTURE} label="Code QR" />)
    const svg = screen.getByRole('img', { name: 'Code QR' })
    const { data, size } = encode(URL_FIXTURE, { ecc: 'M', border: 2 })
    expect(svg).toHaveAttribute('viewBox', `0 0 ${size} ${size}`)

    const expected = new Set<string>()
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) expected.add(`${x},${y}`)
      }),
    )
    const drawn = darkModules(container.querySelector('path')?.getAttribute('d') ?? '')
    expect(drawn.size).toBeGreaterThan(100)
    expect(drawn).toEqual(expected)
  })

  it('carries the three finder patterns a scanner locks on to', () => {
    const { container } = render(<QrCode value={URL_FIXTURE} label="Code QR" />)
    const drawn = darkModules(container.querySelector('path')?.getAttribute('d') ?? '')
    const { size } = encode(URL_FIXTURE, { ecc: 'M', border: 2 })
    const border = 2
    // Each finder is a 7×7 dark ring; its corners are dark, the ring just inside them is light.
    for (const [ox, oy] of [
      [border, border],
      [size - border - 7, border],
      [border, size - border - 7],
    ]) {
      for (const [dx, dy] of [
        [0, 0],
        [6, 0],
        [0, 6],
        [6, 6],
        [3, 3],
      ]) {
        expect(drawn.has(`${ox + dx},${oy + dy}`)).toBe(true)
      }
      expect(drawn.has(`${ox + 1},${oy + 1}`)).toBe(false)
    }
  })

  it('uses no markup string and no inline style, so the strict CSP has nothing to refuse', () => {
    const { container } = render(<QrCode value={URL_FIXTURE} label="Code QR" />)
    expect(container.querySelector('[style]')).toBeNull()
    expect(container.querySelectorAll('svg > *')).toHaveLength(2)
  })

  it('changes with the value it encodes', () => {
    const first = render(<QrCode value={URL_FIXTURE} label="a" />)
    const a = first.container.querySelector('path')?.getAttribute('d')
    cleanup()
    const second = render(<QrCode value={`${URL_FIXTURE}&x=1`} label="b" />)
    expect(second.container.querySelector('path')?.getAttribute('d')).not.toBe(a)
  })
})
