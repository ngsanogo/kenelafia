import { useState } from 'react'
import { Button, Card, FIELD_DATE_CLASS } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { buildRegister, type RegisterData } from '@/reports/register'
import { PrintRegister } from '@/reports/PrintRegister'
import { nowIso, todayLocalIso } from '@/core/clock'
import { userFacingError } from '@/ui/common/errorMessage'
import { withoutSuperseded } from '@/repo/clinical'
import { survivorLookup } from '@/repo/patients'

/** Periodic ANC register generation (CSCOM supervision). */
export function RegisterPanel({ rt, site }: { rt: AppRuntime; site: SiteSingleton }) {
  const today = todayLocalIso()
  const monthStart = today.slice(0, 8) + '01'
  const [start, setStart] = useState(monthStart)
  const [end, setEnd] = useState(today)
  const [register, setRegister] = useState<RegisterData | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function generate() {
    setBusy(true)
    setError(null)
    try {
      // Hydrate, then read sealed fields: on any sealed database `status`, `conceptCode` and `value`
      // live only inside `enc`, so a raw-row read would make `buildRegister`'s first filter
      // (`status === 'finished'`) false for every row — a blank register with no error or warning,
      // which reads as a facility with no activity. `del` / `deletedAt` stay cleartext, so filtering
      // on those before hydrating keeps the decryption bounded to live rows.
      const [rawPatients, rawPregnancies, rawEncounters, rawObservations, survivorOf] =
        await Promise.all([
          rt.db.patients.where('del').equals(0).toArray(),
          rt.db.pregnancies.where('del').equals(0).toArray(),
          rt.db.encounters.where('del').equals(0).toArray(),
          rt.db.observations.filter((o) => o.deletedAt == null).toArray(),
          survivorLookup(rt.db),
        ])
      // One line per woman: what was noted on a record merged since belongs to the one that stays.
      const ofPerson = <T extends { patientId: string }>(rows: T[]): T[] =>
        rows.map((row) => ({ ...row, patientId: survivorOf(row.patientId) }))
      const [patients, pregnancies, encounters, observations] = await Promise.all([
        rt.repos.patients.hydrateRows(rawPatients),
        rt.repos.pregnancies.hydrateRows(rawPregnancies).then(ofPerson),
        rt.repos.encounters.hydrateRows(rawEncounters).then(ofPerson),
        rt.repos.observations.hydrateRows(rawObservations).then(ofPerson),
      ])
      setRegister(
        buildRegister({
          siteName: site.name,
          periodStart: start,
          periodEnd: end,
          patients,
          pregnancies,
          encounters,
          observations: withoutSuperseded(observations).map((o) => ({
            patientId: o.patientId,
            conceptCode: o.conceptCode,
            value: o.value,
          })),
          at: nowIso(),
        }),
      )
    } catch (e) {
      // A register that fails must SAY so. Silence here is indistinguishable from a period with
      // no activity — the worst possible confusion on a supervision document.
      setError(userFacingError(e))
      setRegister(null)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Card title={S.register.title} description={S.register.intro}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink">{S.register.from}</span>
            <input
              type="date"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className={FIELD_DATE_CLASS}
            />
          </label>
          <label className="flex flex-col gap-2">
            <span className="text-sm font-medium text-ink">{S.register.to}</span>
            <input
              type="date"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
              className={FIELD_DATE_CLASS}
            />
          </label>
          <Button onPress={() => void generate()} isPending={busy}>
            {busy ? S.common.loading : S.register.generate}
          </Button>
        </div>
        {error ? (
          <p className="mt-3 text-sm text-alert" role="alert">
            {error}
          </p>
        ) : null}
      </Card>
      {register ? <PrintRegister data={register} onClose={() => setRegister(null)} /> : null}
    </>
  )
}
