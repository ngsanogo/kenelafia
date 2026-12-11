import { encodeCode39, toCode39Payload } from '@/core/barcode'

/**
 * Inline SVG Code 39 barcode. No dependency, no canvas — the module widths come from the
 * pure encoder in `@/core/barcode`, rendered as black rectangles on white with a quiet zone on each
 * side (a scanner needs the margin). `module` is the narrow-bar width in px; bars sit at even module
 * indices (bar/space alternate, starting with a bar).
 */
export function Barcode({
  value,
  height = 56,
  module = 2,
  className,
}: {
  value: string
  height?: number
  /** Narrow-bar width in px. */
  module?: number
  className?: string
}) {
  const payload = toCode39Payload(value)
  const modules = encodeCode39(payload)
  const quiet = 10 * module // Code 39 needs a quiet zone ≥ 10 narrow modules.
  const barsWidth = modules.reduce((sum, m) => sum + m, 0) * module
  const totalWidth = barsWidth + quiet * 2

  const bars: { x: number; w: number }[] = []
  let x = quiet
  modules.forEach((m, i) => {
    const w = m * module
    if (i % 2 === 0) bars.push({ x, w }) // even index = bar
    x += w
  })

  return (
    <svg
      role="img"
      aria-label={payload}
      viewBox={`0 0 ${totalWidth} ${height}`}
      width={totalWidth}
      height={height}
      className={className}
      preserveAspectRatio="xMidYMid meet"
    >
      <rect x={0} y={0} width={totalWidth} height={height} fill="#ffffff" />
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y={0} width={b.w} height={height} fill="#000000" />
      ))}
    </svg>
  )
}
