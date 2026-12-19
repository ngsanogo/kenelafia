import { S } from '@/i18n'
import { minAxisSpanFor, pickTicks, valueRange } from './axis'
import { CHART, TickLabels, ValueAxis, type TrendPoint } from './TrendChart'
import type { ReferenceBand } from '@/clinical/referenceBands'

export interface BloodPressurePoint {
  label: string
  x: number
  systolic: number
  diastolic: number
}

/** Room on the right for a reference value ("140"), written at the end of its line. */
const REF_LABEL_ROOM = 28

/**
 * Combined systolic + diastolic trend — two series on one axis with optional reference lines from
 * the signed clinical pack. SVG pure (offline-first), same visual language as {@link TrendChart}.
 *
 * The two series are told apart without colour, three ways at once: systolic is a solid ink line
 * with round dots, diastolic a dashed line in the second ink with open squares, and the caption
 * names each with the same line and mark drawn beside its word.
 */
export function BloodPressureTrendChart({
  title,
  unit,
  points,
  systolicBand,
  diastolicBand,
}: {
  title: string
  unit?: string
  points: BloodPressurePoint[]
  systolicBand?: ReferenceBand
  diastolicBand?: ReferenceBand
}) {
  const { W, H, padL, padT, padB } = CHART
  const plotRight = W - REF_LABEL_ROOM

  const values = points.flatMap((p) => [p.systolic, p.diastolic])
  const refValues = [
    systolicBand?.low,
    systolicBand?.high,
    diastolicBand?.low,
    diastolicBand?.high,
  ].filter((v): v is number => v != null)
  // Blood pressure always gets at least 40 mmHg of axis: a 4 mmHg wobble is not a trend.
  const { yMin, yMax } = valueRange([...values, ...refValues], minAxisSpanFor('ta-systolique', values))

  const xMinR = Math.min(...points.map((p) => p.x))
  const xSpanR = Math.max(...points.map((p) => p.x)) - xMinR
  const xAt = (px: number) => (xSpanR > 0 ? padL + ((px - xMinR) / xSpanR) * (plotRight - padL) : padL)
  const yAt = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * (H - padT - padB)

  const pathFor = (pick: (p: BloodPressurePoint) => number) =>
    points
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(p.x).toFixed(1)},${yAt(pick(p)).toFixed(1)}`)
      .join(' ')

  const xAtIndex = (i: number) => xAt(points[i].x)
  const ticks = pickTicks(
    points.map((_, i) => xAtIndex(i)),
    points.map((p) => p.label),
  )

  return (
    <figure className="flex min-w-0 flex-col gap-2">
      <figcaption className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        <span className="font-medium text-ink">
          {title}
          {unit ? <span className="font-normal text-muted"> ({unit})</span> : null}
        </span>
        <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
          <span className="inline-flex items-center gap-1">
            <LegendMark kind="systolic" />
            <span>{S.pregnancy.chartSystolicShort}</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <LegendMark kind="diastolic" />
            <span>{S.pregnancy.chartDiastolicShort}</span>
          </span>
        </span>
      </figcaption>
      {/* Decorative: the figcaption names the figure (see TrendChart). */}
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" aria-hidden="true">
        <ValueAxis
          y={yAt}
          high={Math.max(...points.map((p) => p.systolic))}
          low={Math.min(...points.map((p) => p.diastolic))}
          right={plotRight}
        />
        {systolicBand?.high != null ? (
          <ReferenceLine y={yAt(systolicBand.high)} x2={plotRight} label={`${systolicBand.high}`} />
        ) : null}
        {diastolicBand?.high != null ? (
          <ReferenceLine
            y={yAt(diastolicBand.high)}
            x2={plotRight}
            label={`${diastolicBand.high}`}
            dashed
          />
        ) : null}
        <path d={pathFor((p) => p.systolic)} fill="none" stroke="var(--color-ink)" strokeWidth={2} />
        <path
          d={pathFor((p) => p.diastolic)}
          fill="none"
          stroke="var(--color-muted)"
          strokeWidth={2}
          strokeDasharray="4 3"
        />
        {points.map((p, i) => (
          <g key={i}>
            <circle cx={xAt(p.x)} cy={yAt(p.systolic)} r={3} fill="var(--color-ink)" />
            <rect
              x={xAt(p.x) - 3}
              y={yAt(p.diastolic) - 3}
              width={6}
              height={6}
              fill="var(--color-page)"
              stroke="var(--color-muted)"
              strokeWidth={1.5}
            />
          </g>
        ))}
        <TickLabels ticks={ticks} xAt={xAtIndex} labels={points.map((p) => p.label)} />
      </svg>
    </figure>
  )
}

/** The line and mark of one series, drawn at text size beside its name in the caption. */
function LegendMark({ kind }: { kind: 'systolic' | 'diastolic' }) {
  return (
    <svg width="24" height="10" viewBox="0 0 24 10" aria-hidden className="shrink-0">
      {kind === 'systolic' ? (
        <>
          <line x1="0" y1="5" x2="24" y2="5" stroke="var(--color-ink)" strokeWidth={2} />
          <circle cx="12" cy="5" r="3" fill="var(--color-ink)" />
        </>
      ) : (
        <>
          <line
            x1="0"
            y1="5"
            x2="24"
            y2="5"
            stroke="var(--color-muted)"
            strokeWidth={2}
            strokeDasharray="4 3"
          />
          <rect
            x="9"
            y="2"
            width="6"
            height="6"
            fill="var(--color-page)"
            stroke="var(--color-muted)"
            strokeWidth={1.5}
          />
        </>
      )}
    </svg>
  )
}

function ReferenceLine({
  y,
  x2,
  label,
  dashed,
}: {
  y: number
  x2: number
  label: string
  dashed?: boolean
}) {
  return (
    <g>
      <line
        x1={CHART.padL}
        y1={y}
        x2={x2}
        y2={y}
        stroke="var(--color-muted)"
        strokeWidth={1}
        strokeDasharray={dashed ? '1 3' : undefined}
      />
      <text x={x2 + 4} y={y + 4} fill="var(--color-muted)" className="text-xs tabular-nums">
        {label}
      </text>
    </g>
  )
}

/** Aligns systolic and diastolic {@link TrendPoint} series by real abscissa (`x`). */
export function alignBloodPressurePoints(
  systolic: TrendPoint[],
  diastolic: TrendPoint[],
): BloodPressurePoint[] {
  const diaByX = new Map<number, TrendPoint>()
  for (const p of diastolic) {
    if (p.x != null) diaByX.set(p.x, p)
  }
  const out: BloodPressurePoint[] = []
  for (const s of systolic) {
    if (s.x == null) continue
    const d = diaByX.get(s.x)
    if (!d) continue
    out.push({ label: s.label, x: s.x, systolic: s.value, diastolic: d.value })
  }
  return out.sort((a, b) => a.x - b.x)
}
