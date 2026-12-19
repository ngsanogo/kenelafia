import { formatAxisValue, pickTicks, valueRange } from './axis'

/**
 * Clinical trend chart — PURE SVG (no chart library → 100% offline, lightweight, themeable). Plots a
 * measurement series over time with optional reference band and/or WHO-style SD reference curves.
 *
 * Drawn in ink on the page, like the rest of the register: the series is an ink line with ink dots,
 * references are in the second ink, a band is a well. Only the x labels that fit are drawn
 * ({@link pickTicks}); every point keeps its dot.
 */

export interface TrendPoint {
  label: string // x-axis label (short date or gestational age)
  value: number
  x?: number // real axis position (gestational age in days); otherwise index spacing
}

/** Reference curve at a fixed z-score. None is drawn when the product ships no reference table. */
export interface ReferenceCurve {
  z: number
  points: TrendPoint[]
}

/** View box and margins, shared with {@link BloodPressureTrendChart}. Labels are 12 units high. */
export const CHART = { W: 320, H: 136, padL: 40, padR: 12, padT: 12, padB: 24 } as const

export function TrendChart({
  title,
  unit,
  points,
  band,
  referenceCurves,
  minSpan,
}: {
  title: string
  unit?: string
  points: TrendPoint[]
  /** Smallest vertical span drawn, in the measure's unit (`minAxisSpanFor`). */
  minSpan?: number
  /** Flat indicative band (adult/pregnancy thresholds). */
  band?: { low?: number; high?: number }
  /** Age-varying SD curves; when −2 and +2 are both present they are shaded as the normal corridor. */
  referenceCurves?: ReferenceCurve[]
}) {
  const { W, H, padL, padR, padT, padB } = CHART

  const refValues = (referenceCurves ?? []).flatMap((c) => c.points.map((p) => p.value))
  const values = [...points.map((p) => p.value), ...refValues]
  const lows = band?.low != null ? [band.low] : []
  const highs = band?.high != null ? [band.high] : []
  const { yMin, yMax } = valueRange([...values, ...lows, ...highs], minSpan)

  const hasX = points.length > 1 && points.every((p) => p.x != null)
  const xMinR = hasX ? Math.min(...points.map((p) => p.x!)) : 0
  const xSpanR = hasX ? Math.max(...points.map((p) => p.x!)) - xMinR : 0

  const xAtIndex = (i: number) => {
    if (points.length <= 1) return padL
    if (hasX && xSpanR > 0) return padL + ((points[i].x! - xMinR) / xSpanR) * (W - padL - padR)
    return padL + (i * (W - padL - padR)) / (points.length - 1)
  }

  const xAtValue = (xi: number) => {
    if (points.length <= 1) return padL
    if (hasX && xSpanR > 0) return padL + ((xi - xMinR) / xSpanR) * (W - padL - padR)
    return padL
  }

  const y = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * (H - padT - padB)

  const path = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAtIndex(i).toFixed(1)},${y(p.value).toFixed(1)}`)
    .join(' ')

  const curvePath = (curve: ReferenceCurve) =>
    curve.points
      .map((p, i) => {
        const cx = xAtValue(p.x ?? 0)
        return `${i === 0 ? 'M' : 'L'}${cx.toFixed(1)},${y(p.value).toFixed(1)}`
      })
      .join(' ')

  const minus2 = referenceCurves?.find((c) => c.z === -2)
  const plus2 = referenceCurves?.find((c) => c.z === 2)
  const sdBandPath =
    minus2 && plus2 && minus2.points.length >= 2 && plus2.points.length >= 2
      ? [
          ...minus2.points.map((p, i) => {
            const cx = xAtValue(p.x ?? 0)
            return `${i === 0 ? 'M' : 'L'}${cx.toFixed(1)},${y(p.value).toFixed(1)}`
          }),
          ...[...plus2.points]
            .reverse()
            .map((p) => `L${xAtValue(p.x ?? 0).toFixed(1)},${y(p.value).toFixed(1)}`),
          'Z',
        ].join(' ')
      : null

  const ticks = pickTicks(
    points.map((_, i) => xAtIndex(i)),
    points.map((p) => p.label),
  )

  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption className="text-sm font-medium text-ink">
        {title}
        {unit ? <span className="font-normal text-muted"> ({unit})</span> : null}
      </figcaption>
      {/* Decorative: the figcaption names the figure. role="img" + aria-label left the tick
          numbers as visible text outside that name (WCAG 2.5.3 / axe label-content-name-mismatch). */}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" aria-hidden="true">
        {sdBandPath ? <path d={sdBandPath} fill="var(--color-fill)" stroke="none" /> : null}
        {band && (band.low != null || band.high != null) ? (
          <rect
            x={padL}
            y={y(band.high ?? yMax)}
            width={W - padL - padR}
            height={Math.max(0, y(band.low ?? yMin) - y(band.high ?? yMax))}
            fill="var(--color-fill)"
          />
        ) : null}
        {referenceCurves?.map((curve) => {
          // Told apart by their dash, not by a colour: the median solid, ±2 dashed, ±3 dotted.
          const isMedian = curve.z === 0
          const isExtreme = Math.abs(curve.z) === 3
          const dash = isExtreme ? '1 3' : isMedian ? undefined : '4 3'
          return (
            <path
              key={curve.z}
              d={curvePath(curve)}
              fill="none"
              stroke="var(--color-muted)"
              strokeWidth={1}
              strokeDasharray={dash}
            />
          )
        })}
        <ValueAxis
          y={y}
          high={Math.max(...points.map((p) => p.value))}
          low={Math.min(...points.map((p) => p.value))}
        />
        <path d={path} fill="none" stroke="var(--color-ink)" strokeWidth={2} />
        {points.map((p, i) => (
          <circle key={i} cx={xAtIndex(i)} cy={y(p.value)} r={3} fill="var(--color-ink)" />
        ))}
        <TickLabels ticks={ticks} xAt={xAtIndex} labels={points.map((p) => p.label)} />
      </svg>
    </figure>
  )
}

/** Height of a value label in view-box units: two closer than this would print over each other. */
const LABEL_HEIGHT = 12

/**
 * The two axes and, in the second ink, the highest and the lowest value MEASURED, each at its own
 * height. Not the plot's bounds: those carry a margin, and printed « 100,6 » beside a saturation or
 * a height of « 165,6 » nobody measured. Shared with the blood-pressure chart.
 */
export function ValueAxis({
  y,
  high,
  low,
  right = CHART.W - CHART.padR,
}: {
  y: (v: number) => number
  high: number
  low: number
  right?: number
}) {
  const { H, padL, padT, padB } = CHART
  const label = (v: number) => (
    <text
      key={v}
      x={padL - 4}
      y={y(v) + 4}
      textAnchor="end"
      fill="var(--color-muted)"
      className="text-xs tabular-nums"
    >
      {formatAxisValue(v)}
    </text>
  )
  return (
    <g>
      <line x1={padL} y1={padT} x2={padL} y2={H - padB} stroke="var(--color-line)" />
      <line x1={padL} y1={H - padB} x2={right} y2={H - padB} stroke="var(--color-line)" />
      {label(high)}
      {y(low) - y(high) >= LABEL_HEIGHT ? label(low) : null}
    </g>
  )
}

/** The x labels {@link pickTicks} kept, under the axis. */
export function TickLabels({
  ticks,
  xAt,
  labels,
}: {
  ticks: { index: number; anchor: 'start' | 'middle' | 'end' }[]
  xAt: (i: number) => number
  labels: string[]
}) {
  const { H, padB } = CHART
  return (
    <g>
      {ticks.map(({ index, anchor }) => (
        <text
          key={index}
          x={xAt(index)}
          y={H - padB + 16}
          textAnchor={anchor}
          fill="var(--color-muted)"
          className="text-xs tabular-nums"
        >
          {labels[index]}
        </text>
      ))}
    </g>
  )
}
