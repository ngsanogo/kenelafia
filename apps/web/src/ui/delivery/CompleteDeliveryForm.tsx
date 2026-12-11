import { useState, type FormEvent } from 'react'
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  Button,
  Card,
  Field,
  NumberInput,
  SelectField,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { WriteContext } from '@/repo/repository'
import type {
  AdministrativeGender,
  BirthRecord,
  Delivery,
  PerinealTearGrade,
  PlacentaDelivery,
} from '@kenelafia/domain/entities'
import { completeDelivery, InvalidBirthRecordsError } from '@/repo/deliveries'
import { getValueSet } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'
import { userFacingError } from '@/ui/common/errorMessage'
import { genderLabel } from '@/ui/patient/patientLabels'
import { clearableText } from '@/core/clearableField'

type DraftBirth = {
  outcome: BirthRecord['outcome']
  sex: AdministrativeGender | ''
  birthWeightGrams: number
  apgar1: number
  apgar5: number
  apgar10: number
  resuscitation: string
}

const EMPTY_BIRTH: DraftBirth = {
  outcome: 'live-birth',
  sex: '',
  birthWeightGrams: Number.NaN,
  apgar1: Number.NaN,
  apgar5: Number.NaN,
  apgar10: Number.NaN,
  resuscitation: '',
}

function finiteOrUndef(n: number): number | undefined {
  return Number.isFinite(n) ? n : undefined
}

/**
 * Closes labour with one row per baby. No postpartum-haemorrhage cut-off, no partogram action
 * line — `estimatedBloodLossMl` is stored raw.
 */
export function CompleteDeliveryForm({
  rt,
  ctx,
  delivery,
  patientName,
  onCancel,
  onCompleted,
}: {
  rt: AppRuntime
  ctx: WriteContext
  delivery: Delivery
  patientName: string
  onCancel: () => void
  onCompleted: () => void
}) {
  const [deliveryMode, setDeliveryMode] = useState(delivery.deliveryMode ?? '')
  const [births, setBirths] = useState<DraftBirth[]>([{ ...EMPTY_BIRTH }])
  const [episiotomy, setEpisiotomy] = useState(false)
  const [perinealTear, setPerinealTear] = useState<string>('')
  const [placentaDelivery, setPlacentaDelivery] = useState<PlacentaDelivery | ''>('')
  const [retainedPlacenta, setRetainedPlacenta] = useState(false)
  const [bloodLoss, setBloodLoss] = useState(Number.NaN)
  const [complications, setComplications] = useState('')
  const [notes, setNotes] = useState(delivery.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const modeVs = getValueSet('VS_MODE_ACCOUCHEMENT')

  function patchBirth(i: number, patch: Partial<DraftBirth>) {
    setBirths((rows) => rows.map((row, idx) => (idx === i ? { ...row, ...patch } : row)))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (births.length === 0) {
      setError(S.delivery.needBirths)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const recorded: BirthRecord[] = births.map((b, i) => ({
        order: i + 1,
        outcome: b.outcome,
        sex: b.sex || undefined,
        birthWeightGrams: finiteOrUndef(b.birthWeightGrams),
        apgar1: finiteOrUndef(b.apgar1),
        apgar5: finiteOrUndef(b.apgar5),
        apgar10: finiteOrUndef(b.apgar10),
        resuscitation: b.resuscitation.trim() || undefined,
      }))
      await completeDelivery(
        rt.db,
        rt.repos,
        delivery.id,
        {
          deliveryMode: deliveryMode || undefined,
          births: recorded,
          episiotomy,
          perinealTear: perinealTear ? (Number(perinealTear) as PerinealTearGrade) : undefined,
          placentaDelivery: placentaDelivery || undefined,
          retainedPlacenta,
          estimatedBloodLossMl: finiteOrUndef(bloodLoss),
          complications: complications
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
          // Labour notes are often pre-filled; emptying the control must clear the stored value.
          notes: clearableText(notes, delivery.notes),
        },
        ctx,
      )
      onCompleted()
    } catch (err) {
      setError(err instanceof InvalidBirthRecordsError ? err.problems.join('; ') : userFacingError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={fmt(S.delivery.completeFor, { name: patientName })}>
      <form onSubmit={(e) => void submit(e)} className="flex max-w-2xl flex-col gap-4">
        {modeVs ? (
          <SelectField
            label={S.delivery.deliveryMode}
            selectedKey={deliveryMode}
            onChange={setDeliveryMode}
            options={[
              { key: '', label: S.common.notProvided },
              ...modeVs.answers.map((a) => ({ key: a.code, label: conceptLabel(a) })),
            ]}
          />
        ) : null}

        <section className="flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold text-ink">{S.delivery.births}</h3>
            <Button
              type="button"
              variant="secondary"
              onPress={() => setBirths((rows) => [...rows, { ...EMPTY_BIRTH }])}
            >
              {S.delivery.addBirth}
            </Button>
          </div>
          {/* One group of fields per baby, named by its order: space and a heading, no frame. */}
          {births.map((b, i) => (
            <fieldset key={i} className="flex min-w-0 flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <legend className="text-sm font-semibold text-ink">
                  {fmt(S.delivery.birthN, { n: String(i + 1) })}
                </legend>
                {births.length > 1 ? (
                  <Button
                    type="button"
                    variant="quiet"
                    onPress={() => setBirths((rows) => rows.filter((_, idx) => idx !== i))}
                  >
                    {S.delivery.removeBirth}
                  </Button>
                ) : null}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <SelectField
                  label={S.delivery.outcome}
                  selectedKey={b.outcome}
                  onChange={(k) => patchBirth(i, { outcome: k as BirthRecord['outcome'] })}
                  options={[
                    { key: 'live-birth', label: S.delivery.outcomeLive },
                    { key: 'stillbirth-fresh', label: S.delivery.outcomeStillFresh },
                    { key: 'stillbirth-macerated', label: S.delivery.outcomeStillMacerated },
                  ]}
                />
                <SelectField
                  label={S.delivery.sex}
                  selectedKey={b.sex}
                  onChange={(k) => patchBirth(i, { sex: k as AdministrativeGender | '' })}
                  options={[
                    { key: '', label: S.common.notProvided },
                    { key: 'female', label: genderLabel('female') },
                    { key: 'male', label: genderLabel('male') },
                    { key: 'other', label: genderLabel('other') },
                    { key: 'unknown', label: genderLabel('unknown') },
                  ]}
                />
              </div>
              <NumberInput
                label={S.delivery.weightGrams}
                value={b.birthWeightGrams}
                onChange={(n) => patchBirth(i, { birthWeightGrams: n })}
                minValue={0}
                formatOptions={{ useGrouping: false }}
              />
              <div className="grid grid-cols-3 gap-4">
                <NumberInput
                  label={S.delivery.apgar1}
                  value={b.apgar1}
                  onChange={(n) => patchBirth(i, { apgar1: n })}
                  minValue={0}
                  maxValue={10}
                  formatOptions={{ useGrouping: false }}
                />
                <NumberInput
                  label={S.delivery.apgar5}
                  value={b.apgar5}
                  onChange={(n) => patchBirth(i, { apgar5: n })}
                  minValue={0}
                  maxValue={10}
                  formatOptions={{ useGrouping: false }}
                />
                <NumberInput
                  label={S.delivery.apgar10}
                  value={b.apgar10}
                  onChange={(n) => patchBirth(i, { apgar10: n })}
                  minValue={0}
                  maxValue={10}
                  formatOptions={{ useGrouping: false }}
                />
              </div>
              <Field
                label={S.delivery.resuscitation}
                value={b.resuscitation}
                onChange={(v) => patchBirth(i, { resuscitation: v })}
              />
            </fieldset>
          ))}
        </section>

        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-4 accent-ink"
            checked={episiotomy}
            onChange={(e) => setEpisiotomy(e.target.checked)}
          />
          {S.delivery.episiotomy}
        </label>
        <SelectField
          label={S.delivery.perinealTear}
          selectedKey={perinealTear}
          onChange={setPerinealTear}
          options={[
            { key: '', label: S.delivery.perinealTearNone },
            { key: '1', label: S.delivery.perinealTear1 },
            { key: '2', label: S.delivery.perinealTear2 },
            { key: '3', label: S.delivery.perinealTear3 },
            { key: '4', label: S.delivery.perinealTear4 },
          ]}
        />
        <SelectField
          label={S.delivery.placentaDelivery}
          selectedKey={placentaDelivery}
          onChange={(k) => setPlacentaDelivery(k as PlacentaDelivery | '')}
          options={[
            { key: '', label: S.common.notProvided },
            { key: 'spontaneous', label: S.delivery.placentaSpontaneous },
            { key: 'directed', label: S.delivery.placentaDirected },
            { key: 'manual', label: S.delivery.placentaManual },
          ]}
        />
        <label className="flex items-center gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="size-4 accent-ink"
            checked={retainedPlacenta}
            onChange={(e) => setRetainedPlacenta(e.target.checked)}
          />
          {S.delivery.retainedPlacenta}
        </label>
        <NumberInput
          label={S.delivery.bloodLoss}
          description={S.delivery.bloodLossHint}
          value={bloodLoss}
          onChange={setBloodLoss}
          minValue={0}
          formatOptions={{ useGrouping: false }}
        />
        <div className="flex flex-col gap-2">
          <label className={FIELD_LABEL_CLASS} htmlFor="delivery-complications">
            {S.delivery.complications}
          </label>
          <textarea
            id="delivery-complications"
            value={complications}
            onChange={(e) => setComplications(e.target.value)}
            placeholder={S.delivery.complicationsPlaceholder}
            rows={3}
            className={FIELD_CLASS}
          />
        </div>
        <Field label={S.delivery.notes} value={notes} onChange={setNotes} />

        {error ? (
          <p className="text-sm text-alert" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" isDisabled={busy}>
            {busy ? S.common.loading : S.delivery.complete}
          </Button>
          <Button type="button" variant="quiet" onPress={onCancel} isDisabled={busy}>
            {S.delivery.cancel}
          </Button>
        </div>
      </form>
    </Card>
  )
}
