import type { ReactNode } from 'react'
import { AlertTriangle, RefreshCw } from 'lucide-react'
import { S } from '@/i18n'
import { Alert, Card } from '@/ui/common/primitives'
import { NoteAction, NoteLine } from './NoteAction'

/**
 * A panel whose read failed, said as an alert in the panel's own place.
 *
 * The render half of {@link useLoadable}: shown INSTEAD of the list and instead of its empty copy,
 * because "no allergy recorded" on a chart whose allergies could not be read is a false clinical
 * statement. `title` keeps the panel's own heading, so the clinician can still tell WHICH part of the
 * chart is missing. The message says what happened and what to do; `onRetry` (the loadable's
 * `reload`) puts the retry beside it.
 */
export function LoadErrorCard({
  message,
  title,
  onRetry,
}: {
  message: string
  title?: ReactNode
  onRetry?: () => void
}) {
  return (
    <Card>
      {title}
      <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
        <NoteLine
          action={
            onRetry ? (
              <NoteAction onPress={onRetry}>
                <RefreshCw size={14} aria-hidden />
                {S.common.retry}
              </NoteAction>
            ) : null
          }
        >
          {message}
        </NoteLine>
      </Alert>
    </Card>
  )
}
