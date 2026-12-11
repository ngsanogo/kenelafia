import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import {
  dismissRuntimeErrorNotice,
  onRuntimeErrorNotice,
  type RuntimeErrorNotice,
} from '@/core/globalErrors'
import { NoteAction, NoteLine } from '../common/NoteAction'

/**
 * Non-blocking note for unhandled async errors (outside React ErrorBoundaries).
 * Surfaces the fact that something failed without quoting the raw exception message.
 * Nothing is owed unless the screen looks stuck, so it is a quiet note the person can close.
 */
export function GlobalRuntimeErrorBanner() {
  const [notice, setNotice] = useState<RuntimeErrorNotice | null>(null)

  useEffect(() => onRuntimeErrorNotice(setNotice), [])

  if (!notice) return null

  return (
    <Alert tone="info" role="alert" icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}>
      <NoteLine
        action={<NoteAction onPress={() => dismissRuntimeErrorNotice()}>{S.common.close}</NoteAction>}
      >
        {S.errors.runtimeBanner}
      </NoteLine>
    </Alert>
  )
}
