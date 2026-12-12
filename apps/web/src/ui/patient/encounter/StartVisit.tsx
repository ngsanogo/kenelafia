import { useCallback, useEffect, useId, useState } from 'react'
import { AlertTriangle, ArrowLeft } from 'lucide-react'
import { Alert, Button, DateField } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import { getProgram } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { gestationalAge } from '@/clinical/obstetric'
import { gestationalAgeLabel } from '@/clinical/measureText'
import { todayLocalIso } from '@/core/clock'
import { loadSite } from '@/app/runtime'
import { nextVisitRank, resolveSchedule, scheduleEntry, visitWindowWarning } from '@/clinical/schedule'
import { listEncounters } from '@/repo/clinical'
import { localCodeOf } from '@kenelafia/domain/coding'
import { userFacingError } from '@/ui/common/errorMessage'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { EncounterPatientStrip } from '@/ui/patient/EncounterPatientStrip'
import { usePatientClinicalContext } from '@/ui/patient/PatientClinicalContextLine'
import type { VisitScheduleEntry } from '@/clinical/types'
import { beginVisit } from './beginVisit'

/** Pre-visit setup: CPN rank, date, and schedule-window warning under the patient band. */
export function StartVisit({
  rt,
  session,
  patient,
  pregnancy,
  programId,
  formDef,
  onStarted,
  onBack,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  pregnancy?: Pregnancy
  programId: ProgramId
  formDef: FormDefinition
  onStarted: (e: Encounter) => void
  onBack: () => void
}) {
  const program = getProgram(programId)
  const [site, setSite] = useState<Awaited<ReturnType<typeof loadSite>>>(undefined)
  const [typeCode, setTypeCode] = useState('')
  const [date, setDate] = useState(() => todayLocalIso())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const titleId = useId()
  const band = usePatientClinicalContext(rt, patient.id)

  const loadSiteSettings = useCallback(async () => {
    setSite(await loadSite(rt.db))
  }, [rt])

  useLoadEffect(loadSiteSettings)

  const schedule = resolveSchedule(site)
  const isCpn = programId === 'cpn'

  // Finished ranks in this pregnancy — propose the next, not CPN1.
  const [doneCodes, setDoneCodes] = useState<string[] | null>(isCpn && pregnancy ? null : [])
  const loadDone = useCallback(async () => {
    if (!isCpn || !pregnancy) return
    const visits = await listEncounters(rt.db, rt.repos, patient.id, pregnancy.id)
    setDoneCodes(
      visits
        .filter((e) => e.status === 'finished')
        .map((e) => localCodeOf(e.type))
        .filter((c): c is string => c != null),
    )
  }, [rt, isCpn, patient.id, pregnancy])
  useLoadEffect(loadDone)

  useEffect(() => {
    if (!isCpn || typeCode || doneCodes == null) return
    const next = nextVisitRank(schedule, doneCodes)
    if (next) setTypeCode(next.code)
  }, [schedule, typeCode, isCpn, doneCodes])

  const ga = pregnancy?.lmp ? gestationalAge(pregnancy.lmp, date) : null
  const entry = scheduleEntry(schedule, typeCode)

  // Compute in render (same frame as type). Skip useMemo: `entry`/`ga` are new each render.
  const windowWarn = isCpn && entry && ga != null ? visitWindowWarning(entry, ga.weeks) : null

  async function start() {
    setBusy(true)
    setError(null)
    try {
      const enc = await beginVisit(rt, session, {
        patient,
        pregnancy,
        programId,
        date,
        typeCode: isCpn ? typeCode : undefined,
      })
      onStarted(enc)
    } catch (e) {
      setError(userFacingError(e))
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <Button variant="quiet" onPress={onBack} className="self-start">
        <ArrowLeft size={16} aria-hidden /> {S.common.back}
      </Button>
      <EncounterPatientStrip patient={patient} context={band} />
      <form
        aria-labelledby={titleId}
        className="flex max-w-xl flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy) void start()
        }}
      >
        <h2 id={titleId} className="text-lg font-semibold text-ink">
          {formDef.title}
        </h2>
        {isCpn ? <RankChoice schedule={schedule} selected={typeCode} onSelect={setTypeCode} /> : null}
        <DateField
          label={S.encounter.visitDate}
          value={date}
          onChange={setDate}
          description={ga ? `${S.pregnancy.ga} : ${gestationalAgeLabel(ga.totalDays)}` : undefined}
          max={todayLocalIso()}
          isRequired
          autoFocus
        />
        {windowWarn ? (
          <Alert tone="warn" role="status" icon={<AlertTriangle size={16} aria-hidden />}>
            {fmt(windowWarn.kind === 'early' ? S.clinical.visitEarly : S.clinical.visitLate, {
              saWeeks: windowWarn.saWeeks,
              saMin: windowWarn.saMin,
              saMax: windowWarn.saMax,
            })}
          </Alert>
        ) : null}
        {error ? (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          isPending={busy}
          isDisabled={(isCpn && !typeCode) || !program}
          className="self-start"
        >
          {S.encounter.start}
        </Button>
      </form>
    </div>
  )
}

/** CPN ranks with recommended windows; native radios for keyboard selection. */
function RankChoice({
  schedule,
  selected,
  onSelect,
}: {
  schedule: readonly VisitScheduleEntry[]
  selected: string
  onSelect: (code: string) => void
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">{S.encounter.rank}</legend>
      <div className="flex flex-col gap-1">
        {schedule.map((v) => {
          const chosen = v.code === selected
          return (
            <label
              key={v.code}
              className={`flex min-h-10 cursor-pointer items-center gap-3 rounded-md px-3 py-2 text-sm text-ink transition-colors ${
                chosen ? 'bg-fill-strong font-semibold' : 'hover:bg-fill'
              }`}
            >
              <input
                type="radio"
                name="cpn-rank"
                value={v.code}
                checked={chosen}
                onChange={() => onSelect(v.code)}
                className="size-4 shrink-0 accent-ink"
              />
              <span className="min-w-0 flex-1 break-words">{v.frLabel}</span>
              <span className="shrink-0 font-normal text-muted tabular-nums">
                {fmt(S.encounter.rankWindow, { saMin: v.saMin, saMax: v.saMax })}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}
