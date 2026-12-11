import { useEffect, useState, type FormEvent } from 'react'
import { Button, Card, Field, SelectField } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { WriteContext } from '@/repo/repository'
import type { LaborOnset, Patient } from '@kenelafia/domain/entities'
import { openLabor, AlreadyInLaborError } from '@/repo/deliveries'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { userFacingError } from '@/ui/common/errorMessage'
import { usePatientQuickSearch } from '@/ui/patient/usePatientQuickSearch'
import { PatientPicker } from '@/ui/patient/PatientPicker'
import { clearableText } from '@/core/clearableField'

/**
 * Opens labour for a woman — the act that puts her on the labour-ward board.
 *
 * `patient` is set when opened from the chart; omitted on the board, which searches first.
 * An ongoing pregnancy is linked automatically when one exists; its absence does not block
 * (most births in this setting have no ANC card at this facility).
 */
export function OpenLaborForm({
  rt,
  ctx,
  patient,
  onCancel,
  onOpened,
}: {
  rt: AppRuntime
  ctx: WriteContext
  patient?: Patient
  onCancel: () => void
  onOpened: (patientName: string) => void
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Patient | null>(patient ?? null)
  const results = usePatientQuickSearch(rt, query, selected !== null)
  const [laborOnset, setLaborOnset] = useState<LaborOnset | ''>('')
  const [fetalPresentation, setFetalPresentation] = useState('')
  const [notes, setNotes] = useState('')
  const [pregnancyNote, setPregnancyNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!selected) {
      setPregnancyNote(null)
      return
    }
    let alive = true
    void getCurrentPregnancy(rt.db, rt.repos, selected.id).then((pg) => {
      if (!alive) return
      setPregnancyNote(pg ? S.delivery.linkedPregnancy : S.delivery.noPregnancy)
    })
    return () => {
      alive = false
    }
  }, [rt, selected])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!selected) return
    setBusy(true)
    setError(null)
    try {
      const pregnancy = await getCurrentPregnancy(rt.db, rt.repos, selected.id)
      await openLabor(
        rt.db,
        rt.repos,
        {
          patientId: selected.id,
          pregnancyId: pregnancy?.id,
          laborOnset: laborOnset || undefined,
          fetalPresentation: fetalPresentation.trim() || undefined,
          notes: clearableText(notes, undefined),
        },
        ctx,
      )
      onOpened(formatPatientName(selected))
    } catch (err) {
      setError(err instanceof AlreadyInLaborError ? S.delivery.alreadyInLabor : userFacingError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.delivery.openLabor}>
      <form onSubmit={(e) => void submit(e)} className="flex max-w-2xl flex-col gap-4">
        {!selected ? (
          <PatientPicker
            label={S.delivery.searchPatient}
            query={query}
            onQuery={setQuery}
            results={results}
            onPick={setSelected}
          />
        ) : (
          <>
            <p className="text-base font-semibold text-ink">
              {fmt(S.delivery.openLaborFor, { name: formatPatientName(selected) })}
            </p>
            {pregnancyNote ? <p className="text-sm text-muted">{pregnancyNote}</p> : null}
            <SelectField
              label={S.delivery.laborOnset}
              selectedKey={laborOnset}
              onChange={(k) => setLaborOnset(k as LaborOnset | '')}
              options={[
                { key: '', label: S.common.notProvided },
                { key: 'spontaneous', label: S.delivery.laborOnsetSpontaneous },
                { key: 'induced', label: S.delivery.laborOnsetInduced },
                { key: 'cesarean-before-labor', label: S.delivery.laborOnsetCesarean },
              ]}
            />
            <Field
              label={S.delivery.fetalPresentation}
              value={fetalPresentation}
              onChange={setFetalPresentation}
              placeholder={S.delivery.fetalPresentationPlaceholder}
            />
            <Field label={S.delivery.notes} value={notes} onChange={setNotes} />
          </>
        )}
        {error ? (
          <p className="text-sm text-alert" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {selected ? (
            <Button type="submit" isDisabled={busy}>
              {busy ? S.common.loading : S.delivery.openLabor}
            </Button>
          ) : null}
          <Button type="button" variant="quiet" onPress={onCancel} isDisabled={busy}>
            {S.delivery.cancel}
          </Button>
        </div>
      </form>
    </Card>
  )
}
