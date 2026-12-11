import { useCallback } from 'react'
import { Wallet } from 'lucide-react'
import { Button, Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { cashQueueCounts } from '@/repo/cashQueue'
import { useLoadable } from '@/ui/common/useLoadable'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import { ListSkeleton } from '../common/ListSkeleton'

/**
 * The till's first line on the home: how many patients wait to pay, and the way to the cash desk.
 * Counted like the navigation's badge (`cashQueueCounts`), so the two never disagree.
 */
export function CashDeskCard({
  rt,
  dispensing,
  onOpenCashDesk,
}: {
  rt: AppRuntime
  /** The person also hands out medicines: dispensed lines count as waiting to be paid. */
  dispensing: boolean
  onOpenCashDesk: () => void
}) {
  const load = useCallback(() => cashQueueCounts(rt.db, rt.repos, { dispensing }), [rt, dispensing])
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  useRefreshOnSyncApplied(reload)
  return (
    <Card
      title={data ? S.dashboard.toCollect(data.patients) : S.nav.billing}
      icon={<Wallet size={18} aria-hidden />}
      description={S.dashboard.toCollectHint}
      action={
        <Button variant="primary" onPress={onOpenCashDesk}>
          {S.dashboard.openCashDesk}
        </Button>
      }
    >
      {loadError ? (
        <p className="text-sm text-alert" role="alert">
          {loadError}
        </p>
      ) : !data ? (
        <ListSkeleton rows={1} />
      ) : null}
    </Card>
  )
}
