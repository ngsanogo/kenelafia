import { useState, type FormEvent } from 'react'
import { Button, Card, Field, SelectField } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { WriteContext } from '@/repo/repository'
import type { AdministrativeGender, BirthRecord, Delivery, Patient } from '@kenelafia/domain/entities'
import { registerNewborn, InvalidBirthRecordsError } from '@/repo/deliveries'
import { formatPatientName, genderLabel } from '@/ui/patient/patientLabels'
import { userFacingError } from '@/ui/common/errorMessage'

/**
 * Creates the baby's OWN patient record. A stillbirth is refused by the repository — the form is
 * only mounted for a live birth without a chart yet.
 */
export function RegisterNewbornForm({
  rt,
  ctx,
  delivery,
  birth,
  mother,
  onCancel,
  onRegistered,
}: {
  rt: AppRuntime
  ctx: WriteContext
  delivery: Delivery
  birth: BirthRecord
  mother: Pick<Patient, 'family'>
  onCancel: () => void
  onRegistered: (newborn: Patient) => void
}) {
  const [family, setFamily] = useState(mother.family)
  const [given, setGiven] = useState('')
  const [gender, setGender] = useState<AdministrativeGender>(birth.sex ?? 'unknown')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const { newborn } = await registerNewborn(
        rt.db,
        rt.repos,
        {
          deliveryId: delivery.id,
          birthOrder: birth.order,
          family: family.trim(),
          given: given
            .split(/\s+/)
            .map((g) => g.trim())
            .filter(Boolean),
          gender,
        },
        ctx,
      )
      onRegistered(newborn)
    } catch (err) {
      setError(err instanceof InvalidBirthRecordsError ? err.problems.join('; ') : userFacingError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card
      title={`${S.delivery.registerNewborn} — ${fmt(S.delivery.birthN, { n: String(birth.order) })}`}
    >
      <form onSubmit={(e) => void submit(e)} className="flex max-w-md flex-col gap-4">
        <Field label={S.patient.family} value={family} onChange={setFamily} isRequired />
        <Field
          label={S.patient.given}
          value={given}
          onChange={setGiven}
          placeholder={S.delivery.newbornGivenPlaceholder}
        />
        <SelectField
          label={S.delivery.sex}
          selectedKey={gender}
          onChange={(k) => setGender(k as AdministrativeGender)}
          options={[
            { key: 'female', label: genderLabel('female') },
            { key: 'male', label: genderLabel('male') },
            { key: 'other', label: genderLabel('other') },
            { key: 'unknown', label: genderLabel('unknown') },
          ]}
        />
        {error ? (
          <p className="text-sm text-alert" role="alert">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" isDisabled={busy || !family.trim()}>
            {busy ? S.common.loading : S.delivery.registerNewborn}
          </Button>
          <Button type="button" variant="quiet" onPress={onCancel} isDisabled={busy}>
            {S.delivery.cancel}
          </Button>
        </div>
      </form>
    </Card>
  )
}

export function newbornNotice(newborn: Patient): string {
  return fmt(S.delivery.registerNewbornDone, { name: formatPatientName(newborn) })
}
