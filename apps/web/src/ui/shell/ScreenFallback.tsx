import { ListSkeleton } from '../common/ListSkeleton'

/**
 * Loading indicator for a lazy screen, shown by the Workspace `<Suspense>` while a module chunk
 * loads. Sober and frugal, accessible (`role="status"` via ListSkeleton), text via i18n.
 */
export function ScreenFallback() {
  return (
    <div className="px-2 py-8">
      <ListSkeleton rows={5} />
    </div>
  )
}
