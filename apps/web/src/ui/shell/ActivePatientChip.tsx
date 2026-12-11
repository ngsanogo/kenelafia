import { X } from 'lucide-react'
import { S, fmt } from '@/i18n'

/**
 * Mid-visit patient cue in the top bar: the patient the clinician left mid-visit, one
 * press away. A well, because it is a live context, not a decoration; the name wraps, never cut.
 */
export function ActivePatientChip({
  name,
  onOpen,
  onDismiss,
}: {
  name: string
  onOpen: () => void
  onDismiss: () => void
}) {
  return (
    <div className="flex max-w-48 min-w-0 items-center rounded-md bg-fill sm:max-w-64">
      <button
        type="button"
        onClick={onOpen}
        // Visible "Patient en cours" + name must sit in the accessible name (WCAG 2.5.3).
        aria-label={`${S.header.activePatient} ${name}. ${fmt(S.header.activePatientReturn, { name })}`}
        className="min-w-0 rounded-md pl-3 text-left transition-colors hover:bg-fill-strong"
      >
        <span className="block text-xs text-muted">{S.header.activePatient}</span>
        <span className="block text-sm leading-tight font-semibold break-words text-ink">{name}</span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={S.header.activePatientDismiss}
        className="grid size-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-fill-strong hover:text-ink"
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  )
}
