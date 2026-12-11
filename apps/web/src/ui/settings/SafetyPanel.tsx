import { useEffect, useMemo, useRef } from 'react'
import { AlertTriangle } from 'lucide-react'
import { S, fmt } from '@/i18n'
import { reportEvent } from '@/core/observability'
import {
  safetyRulesAt,
  type SafetyFinding,
  type SafetyFindingKind,
} from '@kenelafia/domain/prescriptionSafety'

const SEVERITY_RANK: Record<SafetyFinding['severity'], number> = { blocking: 0, warning: 1 }

/** Stable identity for collapsing identical findings on one draft (same rule + line + substance). */
function findingDedupeKey(f: SafetyFinding): string {
  return [
    f.kind,
    String(f.lineIndex),
    f.allergenCode ?? '',
    f.pregnancyClassLabel ?? '',
    String(f.interactionWithLineIndex ?? ''),
    f.interactionLabel ?? '',
    f.againstOngoingTreatment ? 'ongoing' : '',
    f.ongoingTreatmentLabel ?? '',
  ].join('|')
}

/**
 * Blocking first, then warning; drop duplicates that say the same thing twice on one draft.
 * Exported so a test can hold the order without driving the whole prescribe screen.
 */
export function rankSafetyFindings(findings: readonly SafetyFinding[]): SafetyFinding[] {
  const seen = new Set<string>()
  const unique: SafetyFinding[] = []
  for (const f of findings) {
    const key = findingDedupeKey(f)
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(f)
  }
  return unique.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
}

/** Renders one finding as a sentence a prescriber can act on — never a raw code. */
function findingMessage(f: SafetyFinding): string {
  const allergen = f.allergenLabel ?? f.allergenCode ?? ''
  const medication = f.lineLabel
  if (f.kind === 'allergy-direct')
    return fmt(S.prescription.safetyAllergyDirect, { medication, allergen })
  if (f.kind === 'allergy-class') return fmt(S.prescription.safetyAllergyClass, { medication, allergen })
  if (f.kind === 'duplicate-ingredient') {
    if (f.againstOngoingTreatment)
      return fmt(S.prescription.safetyDuplicateOngoing, {
        medication,
        other: f.ongoingTreatmentLabel ?? '',
      })
    return fmt(S.prescription.safetyDuplicate, { medication })
  }
  if (f.kind === 'dose-high') {
    if (f.computedMgPerKgPerDay !== undefined && f.limitMgPerKgPerDay !== undefined)
      return fmt(S.prescription.safetyDoseHighPerKg, {
        medication,
        computed: f.computedMgPerKgPerDay,
        limit: f.limitMgPerKgPerDay,
      })
    return fmt(S.prescription.safetyDoseHighAdult, {
      medication,
      computed: f.computedMgPerDay ?? 0,
      limit: f.limitAdultMgPerDay ?? 0,
    })
  }
  if (f.kind === 'dose-low')
    return fmt(S.prescription.safetyDoseLow, {
      medication,
      computed: f.computedMgPerKgPerDay ?? 0,
      limit: f.limitMgPerKgPerDay ?? 0,
    })
  if (f.kind === 'dose-below-min-age')
    return fmt(S.prescription.safetyDoseMinAge, { medication, minAge: f.minAgeYears ?? 0 })
  if (f.kind === 'dose-unverifiable') return fmt(S.prescription.safetyDoseUnverifiable, { medication })
  if (f.kind === 'pregnancy-contraindicated')
    return fmt(S.prescription.safetyPregnancyContra, {
      medication,
      drugClass: f.pregnancyClassLabel ?? '',
      scope: pregnancyScopeLabel(f.pregnancyTrimesters),
    })
  if (f.kind === 'pregnancy-unverifiable')
    return fmt(S.prescription.safetyPregnancyUnverifiable, {
      medication,
      drugClass: f.pregnancyClassLabel ?? '',
    })
  if (f.kind === 'interaction') {
    if (f.againstOngoingTreatment)
      return fmt(S.prescription.safetyInteractionOngoing, {
        medication,
        other: f.ongoingTreatmentLabel ?? f.interactionWithLabel ?? '',
        risk: f.interactionLabel ?? '',
      })
    return fmt(S.prescription.safetyInteraction, {
      medication,
      other: f.interactionWithLabel ?? '',
      risk: f.interactionLabel ?? '',
    })
  }
  return fmt(S.prescription.safetyUnverifiable, { medication })
}

/** French/English scope phrase for a contraindication's trimesters — display only, so it lives here. */
function pregnancyScopeLabel(trimesters?: readonly number[]): string {
  if (!trimesters || trimesters.length === 0) return S.prescription.pregnancyWhole
  if (trimesters.length >= 3) return S.prescription.pregnancyWhole
  const map: Record<number, string> = {
    1: S.prescription.trimester1,
    2: S.prescription.trimester2,
    3: S.prescription.trimester3,
  }
  return trimesters.map((t) => map[t] ?? '').join(', ')
}

/**
 * Safety findings, shown while the prescription is being written.
 *
 * `role="alert"` on the blocking case and `role="status"` otherwise: a block must interrupt a screen
 * reader, an advisory must not. The override box appears only when something is actually blocked —
 * a permanently visible "reason to override" field teaches people to fill it in by reflex.
 *
 * Exported for its own test: what is counted here has no observable effect on the rendered output,
 * so a test driving the whole screen would pass over a counter that never fires.
 */
export function SafetyPanel({
  findings,
  blocked,
  overrideReason,
  onOverrideReason,
  prescriberRole,
  clinicalSafetyOff = false,
  showInteractionSilence = false,
}: {
  findings: readonly SafetyFinding[]
  blocked: boolean
  overrideReason: string
  onOverrideReason: (v: string) => void
  /**
   * Role of the prescriber, for the fatigue counters. Absent when the session carries none.
   * Not named `role`: this component already puts an ARIA `role` on its own element, and a prop of
   * the same name reads as that attribute to a human and to `jsx-a11y` alike.
   */
  prescriberRole?: string
  /** Go-live Option B: the prescribing-aid engine is compiled out of this image. */
  clinicalSafetyOff?: boolean
  /**
   * Two or more complete lines and no interaction finding: remind that the curated list is truncated
   * (silence ≠ safe).
   */
  showInteractionSilence?: boolean
}) {
  /**
   * Count the alert where it is shown, and at most once per rule per drafting episode.
   *
   * `prescribe` refuses a blocked write and counts that, but the button above is already disabled by
   * then: a prescriber who reads the alert and gives up never reaches it. Counting only in the
   * repository would therefore have produced a metric that is structurally near-zero — a number that
   * looks like "the barrier is rarely hit" when it means "we are not looking where it is hit".
   *
   * Once per rule per episode, not once per finding: the ratio these counters exist for is against
   * `prescription.safety_overridden`, which is one per rule per prescription. Counting per finding
   * would make a three-line prescription look like three alerts and quietly break the rate. The
   * sets are never reset — the panel unmounts when the patient is deselected or the prescription is
   * issued, which is exactly one episode — and they also absorb the double effect invocation of
   * StrictMode.
   */
  const ranked = useMemo(() => rankSafetyFindings(findings), [findings])
  const counted = useRef({
    blocking: new Set<SafetyFindingKind>(),
    warning: new Set<SafetyFindingKind>(),
  })
  useEffect(() => {
    const countOnce = (
      code: 'prescription.safety_blocked' | 'prescription.safety_warning',
      seen: Set<SafetyFindingKind>,
      rules: readonly SafetyFindingKind[],
    ) => {
      for (const rule of rules) {
        if (seen.has(rule)) continue
        seen.add(rule)
        reportEvent(code, { role: prescriberRole, rule })
      }
    }
    if (blocked) {
      countOnce(
        'prescription.safety_blocked',
        counted.current.blocking,
        safetyRulesAt(ranked, 'blocking'),
      )
    }
    countOnce('prescription.safety_warning', counted.current.warning, safetyRulesAt(ranked, 'warning'))
  }, [ranked, blocked, prescriberRole])

  if (clinicalSafetyOff) {
    return (
      <div role="status" aria-live="polite" className="rounded-md bg-warn-soft px-4 py-3">
        <p className="flex items-center gap-2 text-sm font-semibold text-ink">
          <AlertTriangle size={16} aria-hidden className="shrink-0 text-warn" />{' '}
          {S.prescription.safetyDisabledTitle}
        </p>
        <p className="mt-2 text-sm text-ink">{S.prescription.safetyDisabledBody}</p>
      </div>
    )
  }

  if (ranked.length === 0 && !showInteractionSilence) return null
  return (
    <div
      role={blocked ? 'alert' : 'status'}
      aria-live={blocked ? 'assertive' : 'polite'}
      className={`rounded-md px-4 py-3 ${blocked ? 'bg-alert-soft' : 'bg-warn-soft'}`}
    >
      {ranked.length > 0 ? (
        <>
          <p className="flex items-center gap-2 text-sm font-semibold text-ink">
            <AlertTriangle
              size={16}
              aria-hidden
              className={`shrink-0 ${blocked ? 'text-alert' : 'text-warn'}`}
            />{' '}
            {S.prescription.safetyTitle}
          </p>
          <ul className="mt-2 flex list-disc flex-col gap-1 pl-6 text-sm text-ink">
            {ranked.map((f, i) => (
              <li key={`${findingDedupeKey(f)}-${i}`}>{findingMessage(f)}</li>
            ))}
          </ul>
        </>
      ) : null}
      {showInteractionSilence && !ranked.some((f) => f.kind === 'interaction') ? (
        <p className={`text-sm text-ink ${ranked.length > 0 ? 'mt-3' : ''}`}>
          {S.prescription.safetyInteractionSilence}
        </p>
      ) : null}
      {blocked ? (
        <div className="mt-3 flex flex-col gap-2">
          <label className="text-sm font-medium text-ink" htmlFor="rx-safety-override">
            {S.prescription.safetyOverrideLabel}
          </label>
          {/* The look of a Field, on the page colour so it stands out of the note's well. */}
          <textarea
            id="rx-safety-override"
            value={overrideReason}
            onChange={(e) => onOverrideReason(e.target.value)}
            placeholder={S.prescription.safetyOverridePlaceholder}
            rows={2}
            className="w-full rounded-t-md border-0 border-b border-edge bg-page px-3 py-2 text-base text-ink placeholder:text-muted"
          />
          <p className="text-sm text-ink">{S.prescription.safetyOverrideHint}</p>
          {overrideReason.trim() ? null : (
            <p className="text-sm font-medium text-alert">{S.prescription.safetyBlocked}</p>
          )}
        </div>
      ) : null}
    </div>
  )
}
