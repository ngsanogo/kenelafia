import type { ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, Save, ScrollText, XCircle } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { ModuleNav } from '@/ui/modules/contract'

/**
 * The visit's action bar, sticky at the foot of the screen: its one primary action (finish the
 * visit), then save, prescribe and cancel, and on the same line what the clinician must know before
 * pressing — what is missing, what failed, when the draft last reached this workstation.
 * `children` sits above the buttons: the confirmation a Finish can raise.
 */
export function EncounterFormToolbar({
  session,
  nav,
  patientId,
  encounterId,
  busy,
  errorCount,
  saveError,
  draftNote,
  onSave,
  onFinish,
  onCancel,
  children,
}: {
  session: Session
  nav?: ModuleNav
  patientId: string
  encounterId: string
  busy: boolean
  /** Missing required fields, counted once the clinician has tried to finish (0 before). */
  errorCount: number
  saveError: string | null
  /** When the draft was last written, or resumed; absent before the first keystroke. */
  draftNote?: string
  onSave: () => void
  onFinish: () => void
  onCancel: () => void
  children?: ReactNode
}) {
  return (
    // Sticky from the `sm` breakpoint: on a phone the bar closes the form instead of taking a fifth
    // of the screen. z-20: above the flowsheet's sticky first column, which scrolls under the bar.
    <div className="z-20 flex flex-col gap-3 border-t border-line bg-page py-3 sm:sticky sm:bottom-0">
      {children}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {/* Never disabled for missing fields: pressing it is how the clinician learns which ones,
            the errors appearing under them only then. */}
        <Button variant="primary" onPress={onFinish} isDisabled={busy}>
          <CheckCircle2 size={16} aria-hidden /> {S.encounter.finish}
        </Button>
        <Button onPress={onSave} isDisabled={busy}>
          <Save size={16} aria-hidden /> {S.common.save}
        </Button>
        {nav && sessionCan(session, 'prescription:write') ? (
          <Button
            onPress={() =>
              nav.dispatch({
                kind: 'new-prescription',
                patientId,
                encounterId,
              })
            }
            isDisabled={busy}
          >
            <ScrollText size={16} aria-hidden /> {S.encounter.prescribe}
          </Button>
        ) : null}
        <Button variant="quiet" onPress={onCancel} isDisabled={busy}>
          <XCircle size={16} aria-hidden /> {S.encounter.cancel}
        </Button>
        <div className="flex min-w-0 flex-col gap-1 text-sm sm:ml-auto sm:items-end">
          {errorCount > 0 ? (
            <p className="flex items-center gap-1 font-semibold text-alert">
              <AlertTriangle size={16} aria-hidden />
              <span>{fmt(S.encounter.requiredCount, { n: errorCount })}</span>
            </p>
          ) : null}
          {saveError ? (
            <p role="alert" className="flex items-start gap-1 font-semibold text-alert">
              <span className="flex h-5 shrink-0 items-center">
                <AlertTriangle size={16} aria-hidden />
              </span>
              <span>{fmt(S.encounter.saveError, { msg: saveError })}</span>
            </p>
          ) : null}
          {draftNote ? (
            <p className="text-muted" role="status">
              {draftNote}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
