import { useState } from 'react'
import { FIELD_CLASS, FIELD_LABEL_CLASS, Button, Card, SelectField } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { Pregnancy } from '@kenelafia/domain/entities'
import { type ClosePregnancyInput, type PregnancyOutcome } from '@/repo/pregnancy'
import { todayLocalIso } from '@/core/clock'
import { getValueSet } from '@/clinical/registry'
import { userFacingError } from '@/ui/common/errorMessage'
import { conceptLabel } from '@/clinical/conceptNames'
import { clearableText } from '@/core/clearableField'

export function CorrectLmpForm({
  pregnancy,
  onSubmit,
  onCancel,
}: {
  pregnancy: Pregnancy
  onSubmit: (lmp: string) => Promise<void>
  onCancel: () => void
}) {
  const [lmp, setLmp] = useState(pregnancy.lmp ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const today = todayLocalIso()

  async function submit() {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lmp) || lmp > today) return setError(S.pregnancy.lmpInvalid)
    setBusy(true)
    try {
      await onSubmit(lmp)
    } catch (e) {
      setError(userFacingError(e))
      setBusy(false)
    }
  }

  return (
    <Card title={S.pregnancy.correctLmpTitle}>
      <div className="flex max-w-md flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label className={FIELD_LABEL_CLASS} htmlFor="correct-lmp">
            {S.pregnancy.lmp}
          </label>
          <input
            id="correct-lmp"
            type="date"
            value={lmp}
            max={today}
            onChange={(e) => setLmp(e.target.value)}
            className={FIELD_CLASS}
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-alert">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button isDisabled={busy} onPress={() => void submit()}>
            {S.common.save}
          </Button>
          <Button variant="quiet" onPress={onCancel}>
            {S.common.cancel}
          </Button>
        </div>
      </div>
    </Card>
  )
}

export function ClosePregnancyForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (input: ClosePregnancyInput) => Promise<void>
  onCancel: () => void
}) {
  const [outcome, setOutcome] = useState<PregnancyOutcome>('completed')
  const [deliveryDate, setDeliveryDate] = useState('')
  const [deliveryMode, setDeliveryMode] = useState('')
  const [deliveryOutcome, setDeliveryOutcome] = useState('')
  const [deliveryNotes, setDeliveryNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const modeVs = getValueSet('VS_MODE_ACCOUCHEMENT')
  const issueVs = getValueSet('VS_ISSUE_GROSSESSE')

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      await onSubmit({
        outcome,
        deliveryDate: deliveryDate || undefined,
        deliveryMode: deliveryMode || undefined,
        deliveryOutcome: deliveryOutcome || undefined,
        deliveryNotes: clearableText(deliveryNotes, undefined),
      })
    } catch (e) {
      setError(userFacingError(e))
      setBusy(false)
    }
  }

  return (
    <Card title={S.pregnancy.closeTitle}>
      <div className="flex max-w-2xl flex-col gap-4">
        <SelectField
          label={S.pregnancy.outcome}
          options={[
            { key: 'completed', label: S.pregnancy.outcomeCompleted },
            { key: 'aborted', label: S.pregnancy.outcomeAborted },
            { key: 'unknown', label: S.pregnancy.outcomeUnknown },
          ]}
          selectedKey={outcome}
          onChange={(k) => setOutcome(k as PregnancyOutcome)}
        />
        {outcome === 'completed' ? (
          <>
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="close-delivery-date">
                {S.pregnancy.deliveryDate}
              </label>
              <input
                id="close-delivery-date"
                type="date"
                value={deliveryDate}
                onChange={(e) => setDeliveryDate(e.target.value)}
                className={FIELD_CLASS}
              />
            </div>
            {modeVs ? (
              <SelectField
                label={S.pregnancy.deliveryMode}
                options={modeVs.answers.map((a) => ({ key: a.code, label: conceptLabel(a) }))}
                selectedKey={deliveryMode}
                onChange={setDeliveryMode}
              />
            ) : null}
            {issueVs ? (
              <SelectField
                label={S.pregnancy.deliveryOutcome}
                options={issueVs.answers.map((a) => ({ key: a.code, label: conceptLabel(a) }))}
                selectedKey={deliveryOutcome}
                onChange={setDeliveryOutcome}
              />
            ) : null}
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="close-delivery-notes">
                {S.pregnancy.deliveryNotes}
              </label>
              <textarea
                id="close-delivery-notes"
                value={deliveryNotes}
                onChange={(e) => setDeliveryNotes(e.target.value)}
                rows={2}
                className={FIELD_CLASS}
              />
            </div>
          </>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-alert">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button variant="danger" isDisabled={busy} onPress={() => void submit()}>
            {S.pregnancy.close}
          </Button>
          <Button variant="quiet" onPress={onCancel} isDisabled={busy}>
            {S.common.cancel}
          </Button>
        </div>
      </div>
    </Card>
  )
}
