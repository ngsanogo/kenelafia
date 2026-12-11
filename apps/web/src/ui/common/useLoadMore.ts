import { useCallback, useState } from 'react'

/**
 * Growing-window pagination for a "Load more" list.
 *
 * The caller fetches `limit + 1` items (the +1 probe), renders `slice(0, limit)`, and derives
 * `hasMore` from `fetched.length > limit` — so ONE bounded query answers both "what to show" and "is
 * there more", with no separate `count()` (and `.count()` under Dexie is its own trap).
 * Bounded is the point: the fetch is never an unbounded `.toArray()` on the UI thread, it grows one
 * page at a time only when the user asks.
 *
 * `reset()` returns the window to a single page — call it when the underlying FILTER changes (a new
 * search query), so a fresh query starts at the top instead of inheriting the previous window depth.
 */
export function useLoadMore(pageSize: number): {
  limit: number
  loadMore: () => void
  reset: () => void
} {
  const [limit, setLimit] = useState(pageSize)
  const loadMore = useCallback(() => setLimit((l) => l + pageSize), [pageSize])
  const reset = useCallback(() => setLimit(pageSize), [pageSize])
  return { limit, loadMore, reset }
}
