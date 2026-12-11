import { useCallback, useState } from 'react'
import { Check, CircleCheck, CircleDashed, CircleX, X } from 'lucide-react'
import { Alert, Button, Card, Field } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Consent, ConsentPurpose, Patient } from '@kenelafia/domain/entities'
import {
  CONSENT_PURPOSES,
  latestConsentByScope,
  latestConsentPerPurpose,
} from '@kenelafia/domain/consent'
import { listPatientConsents, recordConsent } from '@/repo/consent'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { useLoadable } from '@/ui/common/useLoadable'

const PURPOSE_COPY: Record<ConsentPurpose, { label: string; description: string }> = {
  care: { label: S.consent.purposeCare, description: S.consent.purposeCareDesc },
  quality: { label: S.consent.purposeQuality, description: S.consent.purposeQualityDesc },
  research: { label: S.consent.purposeResearch, description: S.consent.purposeResearchDesc },
  'data-sharing': {
    label: S.consent.purposeDataSharing,
    description: S.consent.purposeDataSharingDesc,
  },
  'secondary-reuse': {
    label: S.consent.purposeSecondaryReuse,
    description: S.consent.purposeSecondaryReuseDesc,
  },
  'sms-reminders': { label: S.consent.purposeSms, description: S.consent.purposeSmsDesc },
}

/**
 * Consent by purpose (spec §5.5): append-only decisions. A study decision overrides general research
 * consent (`effectiveResearchDecision`).
 */
export function ConsentSection({
  rt,
  session,
  patient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
}) {
  // Failed read must not look like "all undecided".
  const loadConsents = useCallback(
    () => listPatientConsents(rt.db, rt.repos, patient.id),
    [rt, patient.id],
  )
  const {
    data: records,
    loadError,
    reload,
  } = useLoadable(loadConsents, { fallbackMessage: S.consent.loadError })
  const [busy, setBusy] = useState<ConsentPurpose | null>(null)
  const [studyId, setStudyId] = useState('')
  const [studyScope, setStudyScope] = useState('')
  const [studyBusy, setStudyBusy] = useState(false)
  const [studyErr, setStudyErr] = useState<string | null>(null)

  const effective = records ? latestConsentPerPurpose(records) : new Map<ConsentPurpose, Consent>()
  // Chain head per `research§study` — never mixed with general consent.
  const studyDecisions = records
    ? [...latestConsentByScope(records).values()].filter((c) => c.purpose === 'research' && c.studyId)
    : []

  async function decide(purpose: ConsentPurpose, decision: 'permit' | 'deny') {
    setBusy(purpose)
    try {
      await recordConsent(rt.db, rt.repos, { patientId: patient.id, purpose, decision }, session.ctx)
      void reload()
    } finally {
      setBusy(null)
    }
  }

  async function decideStudy(id: string, scope: string | undefined, decision: 'permit' | 'deny') {
    const trimmed = id.trim()
    if (!trimmed) {
      setStudyErr(S.consent.studyIdRequired)
      return
    }
    setStudyErr(null)
    setStudyBusy(true)
    // Empty scope → `undefined` (never store "").
    const normScope = scope?.trim()
    try {
      await recordConsent(
        rt.db,
        rt.repos,
        {
          patientId: patient.id,
          purpose: 'research',
          decision,
          studyId: trimmed,
          scope: normScope === '' ? undefined : normScope,
        },
        session.ctx,
      )
      setStudyId('')
      setStudyScope('')
      void reload()
    } finally {
      setStudyBusy(false)
    }
  }

  return (
    <Card title={S.consent.title} description={S.consent.hint} bodyClassName="flex flex-col gap-6">
      <Alert tone="info" role="none">
        {S.consent.reuseNotice}
      </Alert>
      {loadError ? (
        <p role="alert" className="text-sm text-alert">
          {loadError}
        </p>
      ) : records == null ? (
        <ListSkeleton rows={3} />
      ) : (
        <>
          <ul className="flex flex-col">
            {CONSENT_PURPOSES.map((p) => {
              const decision = effective.get(p.id)?.decision
              const copy = PURPOSE_COPY[p.id]
              return (
                <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className="font-semibold text-ink">{copy.label}</span>
                      <StateMark decision={decision} />
                      {p.secondaryUse ? (
                        <span className="text-muted">{S.consent.secondaryUse}</span>
                      ) : null}
                    </p>
                    <p className="text-muted">{copy.description}</p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button
                      onPress={() => void decide(p.id, 'permit')}
                      isDisabled={busy === p.id || decision === 'permit'}
                    >
                      <Check size={16} aria-hidden /> {S.consent.permit}
                    </Button>
                    <Button
                      onPress={() => void decide(p.id, 'deny')}
                      isDisabled={busy === p.id || decision === 'deny'}
                    >
                      <X size={16} aria-hidden />{' '}
                      {p.id === 'research' || p.id === 'secondary-reuse'
                        ? S.consent.opposeResearch
                        : S.consent.deny}
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>

          <div className="flex flex-col gap-4">
            <div>
              <h3 className="text-sm font-semibold text-ink">{S.consent.studiesTitle}</h3>
              <p className="mt-1 text-sm text-muted">{S.consent.studiesHint}</p>
            </div>

            {studyDecisions.length > 0 ? (
              <ul className="flex flex-col">
                {studyDecisions.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2">
                    <div className="min-w-0 flex-1 text-sm">
                      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <span className="font-semibold break-words text-ink">{c.studyId}</span>
                        <StateMark decision={c.decision} />
                      </p>
                      {c.scope ? <p className="break-words text-muted">{c.scope}</p> : null}
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button
                        onPress={() => void decideStudy(c.studyId!, c.scope, 'permit')}
                        isDisabled={studyBusy || c.decision === 'permit'}
                      >
                        <Check size={16} aria-hidden /> {S.consent.studyPermit}
                      </Button>
                      <Button
                        onPress={() => void decideStudy(c.studyId!, c.scope, 'deny')}
                        isDisabled={studyBusy || c.decision === 'deny'}
                      >
                        <X size={16} aria-hidden /> {S.consent.studyDeny}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{S.consent.studyNone}</p>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={S.consent.studyIdLabel}
                value={studyId}
                onChange={(v) => {
                  setStudyId(v)
                  setStudyErr(null)
                }}
                placeholder={S.consent.studyIdPlaceholder}
                autoComplete="off"
                errorMessage={studyErr ?? undefined}
              />
              <Field
                label={S.consent.studyScopeLabel}
                value={studyScope}
                onChange={setStudyScope}
                placeholder={S.consent.studyScopePlaceholder}
                autoComplete="off"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                onPress={() => void decideStudy(studyId, studyScope, 'permit')}
                isDisabled={studyBusy}
              >
                <Check size={16} aria-hidden /> {S.consent.studyPermit}
              </Button>
              <Button
                onPress={() => void decideStudy(studyId, studyScope, 'deny')}
                isDisabled={studyBusy}
              >
                <X size={16} aria-hidden /> {S.consent.studyDeny}
              </Button>
            </div>
          </div>
        </>
      )}
    </Card>
  )
}

function StateMark({ decision }: { decision?: 'permit' | 'deny' }) {
  if (decision === 'permit') {
    return (
      <span className="inline-flex items-center gap-1 self-center text-ok">
        <CircleCheck size={16} aria-hidden /> {S.consent.statePermit}
      </span>
    )
  }
  if (decision === 'deny') {
    return (
      <span className="inline-flex items-center gap-1 self-center text-alert">
        <CircleX size={16} aria-hidden /> {S.consent.stateDeny}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 self-center text-muted">
      <CircleDashed size={16} aria-hidden /> {S.consent.stateNone}
    </span>
  )
}
