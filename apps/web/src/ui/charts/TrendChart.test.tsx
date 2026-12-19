// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { TrendChart, type TrendPoint } from './TrendChart'

/**
 * PURE SVG GEOMETRY tests for the clinical trend chart. Every expected value is recomputed here from
 * the SAME constants the component uses (W=320, H=136, padL=40, padR=12, padT=12, padB=24) so the
 * oracle pins the exact projection, not just "it renders". A wrong x()/y() formula, a wrong
 * accessible name, or a missing reference band must turn one of these red.
 */

// Layout constants — kept in lockstep with TrendChart.tsx.
const W = 320
const padR = 12

/** The <path d> encodes one "M/L<x>,<y>" segment per point; return the x coordinate of each. */
function pathXs(d: string): string[] {
  return d.split(' ').map((seg) => seg.replace(/^[ML]/, '').split(',')[0])
}

function pathD(container: HTMLElement): string {
  const path = container.querySelector('path')
  if (!path) throw new Error('no <path> rendered')
  return path.getAttribute('d') ?? ''
}

describe('TrendChart — accessibility and caption', () => {
  afterEach(cleanup)

  it('leaves the SVG decorative; the figcaption names the figure', () => {
    const points: TrendPoint[] = [{ label: 'S1', value: 70 }]
    const { container } = render(<TrendChart title="Poids" unit="kg" points={points} />)
    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(container.querySelector('figcaption')).toHaveTextContent('Poids (kg)')
  })

  it('renders the figcaption as "title (unit)" when a unit is given', () => {
    const points: TrendPoint[] = [{ label: 'S1', value: 70 }]
    const { container } = render(<TrendChart title="Poids" unit="kg" points={points} />)
    expect(container.querySelector('figcaption')).toHaveTextContent('Poids (kg)')
  })

  it('renders the figcaption as the bare title when no unit is given', () => {
    const points: TrendPoint[] = [{ label: 'S1', value: 70 }]
    const { container } = render(<TrendChart title="Poids" points={points} />)
    const caption = container.querySelector('figcaption')
    expect(caption).toHaveTextContent('Poids')
    // No parenthesised unit suffix leaks in when unit is undefined.
    expect(caption?.textContent).toBe('Poids')
  })
})

describe('TrendChart — path geometry', () => {
  afterEach(cleanup)

  it('places a single point at padL (40) with d exactly "M40.0,62.0"', () => {
    // One point ⇒ x() short-circuits to padL; y() centres it (yMin/yMax bracket the value by ±0.1).
    const points: TrendPoint[] = [{ label: 'S1', value: 70 }]
    const { container } = render(<TrendChart title="Poids" points={points} />)
    expect(pathD(container)).toBe('M40.0,62.0')
  })

  it('index-spaces points without x so the last x equals W-padR (308)', () => {
    // No point carries x ⇒ even index spacing: x(i) = padL + i*(W-padL-padR)/(n-1).
    const points: TrendPoint[] = [
      { label: 'a', value: 10 },
      { label: 'b', value: 20 },
      { label: 'c', value: 15 },
    ]
    const { container } = render(<TrendChart title="Poids" points={points} />)
    const d = pathD(container)
    expect(d).toBe('M40.0,103.7 L174.0,20.3 L308.0,62.0')
    // The final segment sits on the right axis, W-padR = 308.
    expect(pathXs(d).at(-1)).toBe(String(W - padR).concat('.0'))
    expect(pathXs(d).at(-1)).toBe('308.0')
  })

  it('real-scales points by abscissa when every point carries x', () => {
    // Unevenly-spaced ANC visits (gestational age in days): the SLOPE is the clinical signal, so
    // x maps by real position, x(i) = padL + ((xi - xMin)/xSpan)*(W-padL-padR).
    const points: TrendPoint[] = [
      { label: '12 SA', value: 55, x: 84 },
      { label: '26 SA', value: 60, x: 182 },
      { label: '32 SA', value: 62, x: 224 },
      { label: '38 SA', value: 65, x: 266 },
    ]
    const { container } = render(<TrendChart title="Hauteur utérine" points={points} />)
    const xs = pathXs(pathD(container))
    // First anchors at padL, last at W-padR, and the two interior points fall on their computed
    // real-scale positions (184.3 and 246.2) — index spacing would have put them at 129.3 / 218.7.
    expect(xs).toEqual(['40.0', '184.3', '246.2', '308.0'])
  })
})

describe('TrendChart — reference band', () => {
  afterEach(cleanup)

  it('renders one well-coloured rect when a band is given', () => {
    const points: TrendPoint[] = [
      { label: 'a', value: 60 },
      { label: 'b', value: 65 },
    ]
    const { container } = render(
      <TrendChart title="Poids" points={points} band={{ low: 50, high: 70 }} />,
    )
    const rects = container.querySelectorAll('rect')
    expect(rects.length).toBe(1)
    expect(rects[0].getAttribute('fill')).toBe('var(--color-fill)')
  })

  it('renders no rect when no band is given', () => {
    const points: TrendPoint[] = [
      { label: 'a', value: 60 },
      { label: 'b', value: 65 },
    ]
    const { container } = render(<TrendChart title="Poids" points={points} />)
    expect(container.querySelectorAll('rect').length).toBe(0)
  })

  it('shades the corridor between −2 and +2 SD reference curves', () => {
    const points: TrendPoint[] = [
      { label: '01-01', value: 7, x: 100 },
      { label: '04-01', value: 8, x: 200 },
    ]
    const referenceCurves = [
      {
        z: -2,
        points: [
          { label: '01-01', value: 5, x: 100 },
          { label: '04-01', value: 6, x: 200 },
        ],
      },
      {
        z: 2,
        points: [
          { label: '01-01', value: 9, x: 100 },
          { label: '04-01', value: 10, x: 200 },
        ],
      },
    ]
    const { container } = render(
      <TrendChart title="Poids" points={points} referenceCurves={referenceCurves} />,
    )
    const fills = [...container.querySelectorAll('path')].filter(
      (p) => p.getAttribute('fill') === 'var(--color-fill)',
    )
    expect(fills.length).toBe(1)
    expect(fills[0].getAttribute('d')).toMatch(/^M.*Z$/)
  })
})

describe('TrendChart — a flat series stays flat, in the reader’s notation', () => {
  afterEach(cleanup)

  it('draws 175.9–176.1 cm on a 6 cm axis, labelled with decimal commas', () => {
    const points: TrendPoint[] = [
      { label: 'a', value: 175.9 },
      { label: 'b', value: 176 },
      { label: 'c', value: 176.1 },
    ]
    const { container } = render(<TrendChart title="Taille" points={points} minSpan={6} />)
    const texts = [...container.querySelectorAll('text')].map((t) => t.textContent)
    // The axis names what was measured, in the reader's notation; the 6 cm the plot spans to keep
    // the line flat (172,4–179,6) is drawn, not printed. The lowest, a millimetre below, would
    // print over the highest.
    expect(texts).toContain('176,1')
    expect(texts).not.toContain('179,6')
    expect(texts.some((t) => t?.includes('.'))).toBe(false)
  })
})

describe('TrendChart — value axis', () => {
  afterEach(cleanup)

  const axisLabels = (container: HTMLElement) =>
    [...container.querySelectorAll('svg text')].map((t) => t.textContent)

  it('labels the highest and lowest saturation measured, never a margin no oximeter reads', () => {
    const points: TrendPoint[] = [
      { label: 'a', value: 94 },
      { label: 'b', value: 97 },
      { label: 'c', value: 100 },
    ]
    const { container } = render(<TrendChart title="SpO₂" unit="%" points={points} minSpan={6} />)
    const labels = axisLabels(container)
    expect(labels).toContain('100')
    expect(labels).toContain('94')
    // The plot's bounds with their margin: 100,6 and 93,4.
    expect(labels).not.toContain('100,6')
    expect(labels).not.toContain('93,4')
  })

  it('labels one value once when every measure is the same', () => {
    const points: TrendPoint[] = [
      { label: 'a', value: 162 },
      { label: 'b', value: 162 },
    ]
    const { container } = render(<TrendChart title="Taille" unit="cm" points={points} minSpan={6} />)
    expect(axisLabels(container).filter((t) => /^\d/.test(t ?? ''))).toEqual(['162'])
  })
})
