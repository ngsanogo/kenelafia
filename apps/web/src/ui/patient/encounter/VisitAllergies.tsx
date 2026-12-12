import { useCallback, useState, type ReactNode } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { AllergyIntolerance } from '@kenelafia/domain/entities'
import { listActivePatientAllergies } from '@/repo/allergies'
import { foldText } from '@/forms/codedSearch'
import { useLoadable } from '@/ui/common/useLoadable'
import { PatientAllergiesPanel } from '@/ui/patient/PatientAllergiesPanel'

/**
 * Structured allergy list (what prescribing checks) plus free text. Unlisted free text warns and
 * offers one-press curated entry — never auto-match text to a code.
 */
export function VisitAllergies({
  rt,
  session,
  patientId,
  encounterId,
  freeText,
  onChanged,
  field,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
  encounterId: string
  freeText: unknown
  /** The allergy list was written. */
  onChanged: () => void
  field: ReactNode
}) {
  const [suggestion, setSuggestion] = useState<{ text: string; key: number } | undefined>()
  const loadActive = useCallback(
    () => listActivePatientAllergies(rt.db, rt.repos, patientId),
    [rt, patientId],
  )
  const { data: active, reload } = useLoadable(loadActive)
  const text = typeof freeText === 'string' ? freeText.trim() : ''
  const unlisted = text !== '' && active != null && !listedIn(text, active)

  return (
    <div className="flex flex-col gap-4">
      <PatientAllergiesPanel
        rt={rt}
        session={session}
        patientId={patientId}
        encounterId={encounterId}
        suggestion={suggestion}
        onChanged={() => {
          void reload()
          onChanged()
        }}
      />
      {field}
      {unlisted ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <p className="flex items-start gap-1 font-semibold text-warn">
            <span className="flex h-5 shrink-0 items-center">
              <AlertTriangle size={16} aria-hidden />
            </span>
            <span>{S.allergy.freeTextNotChecked}</span>
          </p>
          <Button
            variant="secondary"
            onPress={() => setSuggestion({ text: searchTextOf(text), key: Date.now() })}
          >
            {S.allergy.recordFromFreeText}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/**
 * Loose word overlap with active labels; errs toward "not listed" (extra note beats a silent Rx).
 */
function listedIn(text: string, active: readonly AllergyIntolerance[]): boolean {
  const words = foldText(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 4)
  return active.some((a) =>
    foldText(a.allergenLabel)
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 4)
      .some((label) =>
        words.some((w) => w.startsWith(label.slice(0, 5)) || label.startsWith(w.slice(0, 5))),
      ),
  )
}

/** Allergen portion before parenthesis/comma/colon (reaction text). */
function searchTextOf(text: string): string {
  return text.split(/[(,;:]/)[0].trim()
}
