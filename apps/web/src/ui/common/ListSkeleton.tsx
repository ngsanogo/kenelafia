import type { ReactNode } from 'react'
import { S } from '@/i18n'

/**
 * One pulsing row. Shared so a chart placeholder can reuse the same shape without a second
 * `role="status"` (two live regions would announce "loading" twice to a screen reader).
 */
function SkeletonRows({ rows }: { rows: number }) {
  return Array.from({ length: rows }, (_, i) => (
    <div key={i} className="flex items-center gap-3 px-3 py-2" aria-hidden>
      <div className="h-9 w-9 shrink-0 animate-pulse rounded-full bg-fill-strong" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="h-3 w-1/3 animate-pulse rounded-sm bg-fill-strong" />
        <div className="h-3 w-2/3 animate-pulse rounded-sm bg-fill-strong" />
      </div>
    </div>
  ))
}

function LoadingStatus({ className, children }: { className: string; children: ReactNode }) {
  return (
    <div className={className} role="status" aria-label={S.common.loading}>
      {children}
      <span className="sr-only">{S.common.loading}</span>
    </div>
  )
}

/**
 * Lightweight list placeholder shown while IndexedDB hydrates.
 * Avoids a blank pane (and the frustration of a lone "Chargement…" string) without
 * shipping a heavy skeleton library — sober UI for low-end tablets.
 */
export function ListSkeleton({ rows = 4, className = '' }: { rows?: number; className?: string }) {
  return (
    <LoadingStatus className={`flex flex-col gap-2 ${className}`}>
      <SkeletonRows rows={rows} />
    </LoadingStatus>
  )
}

/**
 * Placeholder for the patient chart while the record itself is still unread.
 * A list of rows would look like other patients arriving; this mirrors the screen that
 * replaces it: back control, identity card, tab strip, then the first cards.
 */
export function ChartSkeleton() {
  return (
    <LoadingStatus className="flex flex-col gap-4">
      <div className="h-8 w-28 animate-pulse rounded-md bg-fill-strong" aria-hidden />
      <div className="flex items-start gap-4 py-4" aria-hidden>
        <div className="h-14 w-14 shrink-0 animate-pulse rounded-full bg-fill-strong" />
        <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
          <div className="h-5 w-1/2 max-w-xs animate-pulse rounded-sm bg-fill-strong" />
          <div className="h-3 w-1/3 max-w-[12rem] animate-pulse rounded-sm bg-fill-strong" />
        </div>
      </div>
      <div className="flex gap-2 overflow-hidden" aria-hidden>
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="h-8 w-24 shrink-0 animate-pulse rounded-sm bg-fill-strong" />
        ))}
      </div>
      <div className="flex flex-col gap-2">
        <SkeletonRows rows={3} />
      </div>
    </LoadingStatus>
  )
}
