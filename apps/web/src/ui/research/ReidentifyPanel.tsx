import { useState } from 'react'
import { Search, ShieldAlert } from 'lucide-react'
import { Button, Card, Field, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { type Session, sessionActor, sessionRights } from '@/auth/session'
import { reidentifyPseudonym, ReasonRequiredError, type ReidentifyMatch } from '@/repo/reidentify'
import {
  ReidentifyPurposeRequiredError,
  REIDENTIFY_PURPOSES,
  type ReidentifyPurpose,
} from '@kenelafia/domain/researchWarehouse'
import { VaultLockedError } from '@/repo/researchExport'
import { userFacingError } from '@/ui/common/errorMessage'

const PURPOSE_LABEL: Record<ReidentifyPurpose, string> = {
  'study-contact': S.reidentify.purposeStudyContact,
  'genetic-finding': S.reidentify.purposeGeneticFinding,
  'incidental-finding': S.reidentify.purposeIncidentalFinding,
  'health-risk-warning': S.reidentify.purposeHealthRiskWarning,
  'data-subject-right': S.reidentify.purposeDataSubjectRight,
  'medical-emergency': S.reidentify.purposeMedicalEmergency,
}

/**
 * Data/Research module — controlled re-identification. Find the patient behind a pseudonym,
 * locally, with a bounded purpose code + free-text justification and systematic audit.
 */
export function ReidentifyPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const [pseudonym, setPseudonym] = useState('')
  const [purpose, setPurpose] = useState<'' | ReidentifyPurpose>('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [match, setMatch] = useState<ReidentifyMatch | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  async function run() {
    setBusy(true)
    setMatch(null)
    setMsg(null)
    try {
      const found = await reidentifyPseudonym(
        rt.db,
        rt.repos,
        {
          ...sessionRights(session),
          actor: sessionActor(session),
          pseudonymKey: session.pseudonymKey,
        },
        pseudonym,
        purpose,
        reason,
      )
      if (found) setMatch(found)
      else setMsg(S.reidentify.notFound)
    } catch (e) {
      if (e instanceof ReasonRequiredError) setMsg(S.reidentify.reasonRequired)
      else if (e instanceof ReidentifyPurposeRequiredError) setMsg(S.reidentify.purposeRequired)
      else if (e instanceof VaultLockedError) setMsg(S.reidentify.vaultLocked)
      else setMsg(userFacingError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.reidentify.title} description={S.reidentify.hint} bodyClassName="flex flex-col gap-4">
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-2">
          <span className="text-sm font-medium text-ink">{S.reidentify.pseudonymLabel}</span>
          <input
            value={pseudonym}
            onChange={(e) => setPseudonym(e.target.value)}
            placeholder={S.reidentify.pseudonymPlaceholder}
            className="min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill px-3 py-2 font-mono text-base text-ink transition-colors placeholder:text-muted hover:bg-fill-strong"
          />
        </label>
        <NativeSelect
          label={S.reidentify.purposeLabel}
          value={purpose}
          onChange={(e) => setPurpose(e.target.value as '' | ReidentifyPurpose)}
        >
          <option value="">{S.common.selectPlaceholder}</option>
          {REIDENTIFY_PURPOSES.map((code) => (
            <option key={code} value={code}>
              {PURPOSE_LABEL[code]}
            </option>
          ))}
        </NativeSelect>
        <div className="sm:col-span-2">
          <Field
            label={S.reidentify.reasonLabel}
            value={reason}
            onChange={setReason}
            placeholder={S.reidentify.reasonPlaceholder}
          />
        </div>
      </div>

      <div>
        <Button
          onPress={() => void run()}
          isDisabled={busy || !pseudonym.trim() || !purpose || !reason.trim()}
        >
          <Search size={16} aria-hidden /> {busy ? S.reidentify.submitting : S.reidentify.submit}
        </Button>
      </div>

      {match ? (
        <div className="flex flex-col gap-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">{S.reidentify.foundName}</dt>
            <dd className="font-semibold break-words text-ink">{match.displayName}</dd>
            <dt className="text-muted">{S.reidentify.foundRecord}</dt>
            <dd className="font-mono text-ink">{match.readableId}</dd>
          </dl>
          <p className="flex items-center gap-1 text-sm text-muted">
            <ShieldAlert size={16} aria-hidden /> {S.reidentify.traced}
          </p>
        </div>
      ) : null}
      {msg ? (
        <p role="status" className="text-sm text-ink">
          {msg}
        </p>
      ) : null}
    </Card>
  )
}
