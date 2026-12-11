import type { ReactNode } from 'react'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'

/**
 * Shared loading / empty / content triad for work queues (lab, pharmacy, imaging…).
 *
 * Why it exists: several screens initialized list state as `[]` and rendered the empty copy
 * while IndexedDB was still loading — clinicians briefly (or longer on low-end tablets) saw
 * "nothing to do" when the queue was simply not ready yet. `null` = still loading; `[]` =
 * genuinely empty. InvoiceList already had this pattern; this component makes it the default.
 */
export function QueueBody({
  loading,
  empty,
  emptyMessage,
  children,
  skeletonRows = 4,
  loadError,
}: {
  loading: boolean
  empty: boolean
  emptyMessage: string
  children: ReactNode
  skeletonRows?: number
  /** When set, shown instead of empty/content (fail closed for the panel). */
  loadError?: string | null
}) {
  if (loadError) return <LoadErrorCard message={loadError} />
  if (loading)
    return (
      <div className="mt-2">
        <ListSkeleton rows={skeletonRows} />
      </div>
    )
  if (empty) return <p className="mt-2 text-sm text-muted">{emptyMessage}</p>
  return children
}
