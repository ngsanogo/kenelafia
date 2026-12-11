import { useCallback } from 'react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { isWorkstationCashDayClosed } from '@/repo/billing'
import { useLoadable } from '@/ui/common/useLoadable'

/**
 * Warns the cashier when today's register is already closed: collections still work offline, but
 * they will not appear on the closed day's totals.
 */
export function CashDayClosedBanner({ rt }: { rt: AppRuntime }) {
  const load = useCallback(async () => isWorkstationCashDayClosed(rt.db, rt.repos), [rt])
  const { data } = useLoadable(load, { fallbackMessage: S.errors.generic })
  if (!data) return null
  return (
    <Alert tone="warn" role="status">
      {S.billing.collectAfterClosingWarning}
    </Alert>
  )
}
