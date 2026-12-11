// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import {
  alignBloodPressurePoints,
  BloodPressureTrendChart,
  type BloodPressurePoint,
} from './BloodPressureTrendChart'
import type { TrendPoint } from './TrendChart'
import { S } from '@/i18n'

/**
 * Combined systolic + diastolic BP trend. Two concerns to pin: the pure join
 * `alignBloodPressurePoints` (correctness of clinical pairing by real abscissa) and the SVG render
 * (two series, reference line, accessible name). No chart library — the DOM is the whole contract.
 */
describe('alignBloodPressurePoints', () => {
  it('joins systolic and diastolic by real abscissa into exact BP points', () => {
    const systolic: TrendPoint[] = [
      { label: 'J1', value: 120, x: 1 },
      { label: 'J2', value: 130, x: 2 },
    ]
    const diastolic: TrendPoint[] = [
      { label: 'J1', value: 80, x: 1 },
      { label: 'J2', value: 85, x: 2 },
    ]
    expect(alignBloodPressurePoints(systolic, diastolic)).toEqual([
      { label: 'J1', x: 1, systolic: 120, diastolic: 80 },
      { label: 'J2', x: 2, systolic: 130, diastolic: 85 },
    ])
  })

  it('drops any systolic point whose x is missing', () => {
    const systolic: TrendPoint[] = [
      { label: 'ok', value: 120, x: 1 },
      { label: 'noX', value: 118 }, // x undefined → cannot be placed on the axis
    ]
    const diastolic: TrendPoint[] = [
      { label: 'ok', value: 80, x: 1 },
      { label: 'diaNoX', value: 70 }, // x undefined → never indexed for the join
    ]
    // Only the point carrying an abscissa survives.
    expect(alignBloodPressurePoints(systolic, diastolic)).toEqual([
      { label: 'ok', x: 1, systolic: 120, diastolic: 80 },
    ])
  })

  it('drops a systolic x that has no matching diastolic reading', () => {
    const systolic: TrendPoint[] = [
      { label: 'a', value: 120, x: 1 },
      { label: 'b', value: 122, x: 5 }, // no diastolic at x === 5
    ]
    const diastolic: TrendPoint[] = [{ label: 'a', value: 80, x: 1 }]
    expect(alignBloodPressurePoints(systolic, diastolic)).toEqual([
      { label: 'a', x: 1, systolic: 120, diastolic: 80 },
    ])
  })

  it('sorts the result ascending by x and pairs by abscissa, not by array position', () => {
    // Both series are shuffled AND ordered so an index-based join would mis-pair every point.
    const systolic: TrendPoint[] = [
      { label: 'c', value: 140, x: 3 },
      { label: 'a', value: 120, x: 1 },
      { label: 'b', value: 130, x: 2 },
    ]
    const diastolic: TrendPoint[] = [
      { label: 'b', value: 85, x: 2 },
      { label: 'c', value: 90, x: 3 },
      { label: 'a', value: 80, x: 1 },
    ]
    const out = alignBloodPressurePoints(systolic, diastolic)
    expect(out.map((p) => p.x)).toEqual([1, 2, 3])
    expect(out).toEqual([
      { label: 'a', x: 1, systolic: 120, diastolic: 80 },
      { label: 'b', x: 2, systolic: 130, diastolic: 85 },
      { label: 'c', x: 3, systolic: 140, diastolic: 90 },
    ])
  })
})

const points: BloodPressurePoint[] = [
  { label: 'J1', x: 1, systolic: 120, diastolic: 80 },
  { label: 'J2', x: 2, systolic: 130, diastolic: 85 },
]

describe('BloodPressureTrendChart', () => {
  /** The plot SVG is a direct child of the figure; legend marks nest smaller SVGs in the caption. */
  function plotSvg(container: HTMLElement): SVGSVGElement {
    const svg = container.querySelector('figure > svg')
    if (!(svg instanceof SVGSVGElement)) throw new Error('plot svg missing')
    return svg
  }

  it('draws a solid systolic path and a dashed diastolic path', () => {
    const { container } = render(<BloodPressureTrendChart title="Pression artérielle" points={points} />)
    const paths = Array.from(plotSvg(container).querySelectorAll('path'))
    // Exactly the two series — reference lines are <line>, not <path>.
    expect(paths.length).toBe(2)

    const systolicPath = paths.find((p) => p.getAttribute('stroke') === 'var(--color-ink)')
    const diastolicPath = paths.find((p) => p.getAttribute('stroke-dasharray') === '4 3')
    expect(systolicPath).toBeTruthy()
    expect(diastolicPath).toBeTruthy()
    // The systolic series is solid (no dash); the diastolic series is dashed in the second ink.
    expect(systolicPath?.getAttribute('stroke-dasharray')).toBeNull()
    expect(diastolicPath?.getAttribute('stroke')).toBe('var(--color-muted)')
  })

  it('renders a reference line and its numeric label for systolicBand.high', () => {
    const { container } = render(
      <BloodPressureTrendChart
        title="Pression artérielle"
        points={points}
        systolicBand={{ high: 140 }}
      />,
    )
    // Two axes (y + x) plus one reference line for the high bound.
    expect(plotSvg(container).querySelectorAll('line').length).toBe(3)
    // The bound value is rendered as a label.
    expect(screen.getByText('140')).toBeInTheDocument()
  })

  it('leaves the SVG decorative and shows the localized SBP/DBP legend in the caption', () => {
    const { container } = render(<BloodPressureTrendChart title="Pression artérielle" points={points} />)
    expect(plotSvg(container)).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(container.querySelector('figcaption')).toHaveTextContent('Pression artérielle')
    expect(screen.getByText(S.pregnancy.chartSystolicShort)).toBeInTheDocument()
    expect(screen.getByText(S.pregnancy.chartDiastolicShort)).toBeInTheDocument()
  })

  it('marks each reading twice without colour: a filled dot for systolic, an open square for diastolic', () => {
    const { container } = render(<BloodPressureTrendChart title="Pression artérielle" points={points} />)
    const svg = plotSvg(container)
    const dots = svg.querySelectorAll('circle')
    const squares = svg.querySelectorAll('rect')
    expect(dots.length).toBe(points.length)
    expect(squares.length).toBe(points.length)
    for (const dot of dots) expect(dot.getAttribute('fill')).toBe('var(--color-ink)')
    // Open: filled with the page, drawn by its edge — readable when the two series cross.
    for (const square of squares) expect(square.getAttribute('fill')).toBe('var(--color-page)')
  })
})
