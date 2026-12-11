import { CircleCheck } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'

/** The save button of a settings form, and the word that says it took. */
export function SaveRow({
  onSave,
  busy,
  isDisabled = false,
  saved,
  savedLabel = S.settings.saved,
}: {
  onSave: () => void
  busy: boolean
  isDisabled?: boolean
  saved: boolean
  savedLabel?: string
}) {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <Button onPress={onSave} isPending={busy} isDisabled={isDisabled}>
        {S.common.save}
      </Button>
      {saved ? (
        <span role="status" className="inline-flex items-center gap-1 text-sm text-ink">
          <CircleCheck size={16} aria-hidden />
          {savedLabel}
        </span>
      ) : null}
    </div>
  )
}
