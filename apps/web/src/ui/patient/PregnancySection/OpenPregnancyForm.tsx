import { useState } from 'react'
import { FIELD_CLASS, FIELD_LABEL_CLASS, Button, Card, NumberInput } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { type OpenPregnancyInput } from '@/repo/pregnancy'
import { gestationalAge, isImplausibleLmp, gpaCoherenceIssue } from '@/clinical/obstetric'
import { todayLocalIso } from '@/core/clock'
import { userFacingError } from '@/ui/common/errorMessage'

export function OpenPregnancyForm({
  termDays,
  onSubmit,
  onCancel,
}: {
  termDays: number
  onSubmit: (input: OpenPregnancyInput) => Promise<void>
  onCancel: () => void
}) {
  const [lmp, setLmp] = useState('')
  const [lmpCertain, setLmpCertain] = useState(true)
  const [gravida, setGravida] = useState<number>(NaN)
  const [para, setPara] = useState<number>(NaN)
  const [abortions, setAbortions] = useState<number>(NaN)
  const [stillbirths, setStillbirths] = useState<number>(NaN)
  const [fetuses, setFetuses] = useState(1)
  const [priorCesarean, setPriorCesarean] = useState(false)
  const [retrospective, setRetrospective] = useState(false)
  const [deliveryDate, setDeliveryDate] = useState('')
  const [weeksAtDelivery, setWeeksAtDelivery] = useState<number>(NaN)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const today = todayLocalIso()

  async function submit() {
    setError(null)
    if (retrospective) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) || deliveryDate > today)
        return setError(S.pregnancy.deliveryDateInvalid)
      if (!Number.isFinite(weeksAtDelivery) || weeksAtDelivery < 20 || weeksAtDelivery > 45)
        return setError(S.pregnancy.reportedWeeksInvalid)
    } else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(lmp) || lmp > today) return setError(S.pregnancy.lmpInvalid)
      if (isImplausibleLmp(lmp, today)) return setError(S.pregnancy.lmpImplausible)
    }
    if (gpaCoherenceIssue(gravida, para)) return setError(S.pregnancy.gpaIncoherent)
    setBusy(true)
    try {
      await onSubmit({
        ...(retrospective
          ? { reportedDelivery: { deliveryDate, weeksAtDelivery } }
          : { lmp, lmpCertain }),
        gravida: Number.isNaN(gravida) ? undefined : gravida,
        para: Number.isNaN(para) ? undefined : para,
        abortions: Number.isNaN(abortions) ? undefined : abortions,
        stillbirths: Number.isNaN(stillbirths) ? undefined : stillbirths,
        fetuses,
        priorCesarean,
        gestationDays: termDays,
      })
    } catch (e) {
      setError(userFacingError(e))
      setBusy(false)
    }
  }

  const ga = /^\d{4}-\d{2}-\d{2}$/.test(lmp) ? gestationalAge(lmp, today) : null

  return (
    <Card title={S.pregnancy.openTitle}>
      <form
        className="flex max-w-2xl flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) void submit()
        }}
      >
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            checked={retrospective}
            onChange={(e) => setRetrospective(e.target.checked)}
            className="h-4 w-4 accent-ink"
          />
          {S.pregnancy.retrospective}
        </label>
        {retrospective ? (
          <>
            <p className="text-sm text-muted">{S.pregnancy.retrospectiveHint}</p>
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="reportedDeliveryDate">
                {S.pregnancy.reportedDeliveryDate}
              </label>
              <input
                id="reportedDeliveryDate"
                type="date"
                value={deliveryDate}
                max={today}
                onChange={(e) => setDeliveryDate(e.target.value)}
                autoFocus
                className={FIELD_CLASS}
              />
            </div>
            <NumberInput
              label={S.pregnancy.reportedWeeks}
              value={weeksAtDelivery}
              onChange={setWeeksAtDelivery}
              minValue={20}
              maxValue={45}
              formatOptions={{ useGrouping: false }}
            />
          </>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <label className={FIELD_LABEL_CLASS} htmlFor="lmp">
                {S.pregnancy.lmp}
              </label>
              <input
                id="lmp"
                type="date"
                value={lmp}
                max={today}
                onChange={(e) => setLmp(e.target.value)}
                autoFocus
                className={FIELD_CLASS}
              />
              <p className="text-sm text-muted">
                {S.pregnancy.lmpHint}
                {ga ? ` — ${ga.label}` : ''}
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={lmpCertain}
                onChange={(e) => setLmpCertain(e.target.checked)}
                className="h-4 w-4 accent-ink"
              />
              {S.pregnancy.lmpCertain}
            </label>
          </>
        )}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <NumberInput
            label={S.pregnancy.gravida}
            value={gravida}
            onChange={setGravida}
            minValue={0}
            formatOptions={{ useGrouping: false }}
          />
          <NumberInput
            label={S.pregnancy.para}
            value={para}
            onChange={setPara}
            minValue={0}
            formatOptions={{ useGrouping: false }}
          />
          <NumberInput
            label={S.pregnancy.abortions}
            value={abortions}
            onChange={setAbortions}
            minValue={0}
            formatOptions={{ useGrouping: false }}
          />
          <NumberInput
            label={S.pregnancy.stillbirths}
            value={stillbirths}
            onChange={setStillbirths}
            minValue={0}
            formatOptions={{ useGrouping: false }}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <NumberInput
            label={S.pregnancy.fetuses}
            value={fetuses}
            onChange={setFetuses}
            minValue={1}
            maxValue={5}
            formatOptions={{ useGrouping: false }}
          />
          <label className="flex items-end gap-2 pb-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={priorCesarean}
              onChange={(e) => setPriorCesarean(e.target.checked)}
              className="h-4 w-4 accent-ink"
            />
            {S.pregnancy.priorCesarean}
          </label>
        </div>
        {error ? (
          <p role="alert" className="text-sm text-alert">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button type="submit" isDisabled={busy}>
            {busy ? S.common.loading : S.pregnancy.open}
          </Button>
          <Button type="button" variant="quiet" onPress={onCancel} isDisabled={busy}>
            {S.common.cancel}
          </Button>
        </div>
      </form>
    </Card>
  )
}
