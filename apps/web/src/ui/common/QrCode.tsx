import { useMemo } from 'react'
import { encode } from 'uqr'

/**
 * A QR code drawn as one SVG path, from a matrix `uqr` computes (MIT, zero dependencies, a port of
 * Project Nayuki's encoder).
 *
 * Why not the library's own `renderSVG`: it returns markup as a string, and inserting a string is
 * `innerHTML` — the one thing the production Content-Security-Policy is built to make pointless.
 * Here React creates the elements; there is no markup string anywhere, and no `style`
 * attribute either, so `style-src` without `unsafe-inline` has nothing to refuse.
 *
 * Error correction `M` (15 %): an authenticator app scans a screen, not a crumpled sticker, and the
 * lower level keeps the modules large on a small phone camera.
 *
 * Black on its own white square in both themes: a scanner reads dark modules on a light field, and
 * the border modules are the quiet zone, so no frame is drawn around it.
 */
export function QrCode({ value, label, size = 176 }: { value: string; label: string; size?: number }) {
  const { path, extent } = useMemo(() => {
    const { data, size: modules } = encode(value, { ecc: 'M', border: 2 })
    let d = ''
    for (let y = 0; y < modules; y++) {
      for (let x = 0; x < modules; x++) {
        if (data[y][x]) d += `M${x} ${y}h1v1h-1z`
      }
    }
    return { path: d, extent: modules }
  }, [value])

  return (
    <svg
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${extent} ${extent}`}
      shapeRendering="crispEdges"
      className="rounded-sm"
    >
      <rect width={extent} height={extent} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  )
}
