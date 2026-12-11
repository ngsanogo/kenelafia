import { AlertTriangle } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { checkPlausibility } from '@/clinical/plausibility'
import { getConcept } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'
import { StatusNote } from './StatusNote'

/** Plausibility findings above the form; refusals render as alerts, out-of-range as warnings. */
export function PlausibilityWarnings({ items }: { items: ReturnType<typeof checkPlausibility> }) {
  return (
    <StatusNote
      label={S.encounter.entryChecksLabel}
      lines={items.map((p) => {
        const concept = getConcept(p.conceptCode)
        return {
          key: p.conceptCode,
          level: p.refused ? 'alert' : 'warn',
          text: fmt(S.encounter.entryCheckLine, {
            field: concept ? conceptLabel(concept) : p.conceptCode,
            message: fmt(
              p.refused ? S.encounter.plausibilityImpossible : S.encounter.plausibilityOutOfRange,
              { range: p.range ?? '' },
            ),
          }),
        }
      })}
    />
  )
}

/** Confirm finishing despite out-of-range values (shown in the visit action bar). */
export function PlausibilityConfirm({
  onConfirm,
  onCancel,
}: {
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-warn-soft px-4 py-3 text-sm text-ink"
    >
      <p className="flex min-w-0 flex-1 items-start gap-2">
        <span className="flex h-5 shrink-0 items-center text-warn">
          <AlertTriangle size={16} aria-hidden />
        </span>
        <span>{S.encounter.plausibilityConfirm}</span>
      </p>
      <div className="flex gap-2">
        <Button onPress={onConfirm}>{S.common.confirm}</Button>
        <Button variant="quiet" onPress={onCancel}>
          {S.common.cancel}
        </Button>
      </div>
    </div>
  )
}
