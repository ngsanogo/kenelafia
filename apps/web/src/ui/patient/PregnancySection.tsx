import { useCallback, useState } from 'react'
import { Baby, Plus } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { S } from '@/i18n'
import { loadSite, type AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import {
  openPregnancy,
  closePregnancy,
  correctLmp,
  getCurrentPregnancy,
  listPregnancies,
} from '@/repo/pregnancy'
import { encounterListAccessForSession, listEncounters, pregnancyObservations } from '@/repo/clinical'
import { buildCareCalendar } from '@/clinical/careCalendar'
import { resolveSchedule, resolveTermDays } from '@/clinical/schedule'
import { buildCarnet, type CarnetData } from '@/reports/carnet'
import { PrintCarnet } from '@/reports/PrintCarnet'
import { LongitudinalView } from './LongitudinalView'
import { CareCalendar } from './CareCalendar'
import { nowIso, todayLocalIso } from '@/core/clock'
import { localCodeOf } from '@kenelafia/domain/coding'
import { PREGNANCY_ELIGIBILITY } from '@/clinical/catalog'
import { isEligible } from '@kenelafia/domain/programs'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { OngoingPregnancy, EncounterList, PregnancyHistory } from './PregnancySection/views'
import { OpenPregnancyForm } from './PregnancySection/OpenPregnancyForm'
import { CorrectLmpForm, ClosePregnancyForm } from './PregnancySection/editForms'

/**
 * Pregnancy lifecycle panel: open/close a pregnancy, correct the LMP, print the carnet, and read the
 * care calendar, longitudinal chart, encounter history and past pregnancies. It does not start
 * consultations — that single entry path belongs to {@link ClinicalProgramsSection}, which already
 * carries the current pregnancy into the CPN it launches. `onOpenEncounter` only navigates to an
 * already-recorded visit of this pregnancy; it never creates one.
 *
 * `depth`:
 * - `summary` — open/close + the ongoing card (what Résumé needs before starting CPN).
 * - `full` — also calendar, carnet print, visit list, longitudinal chart and past pregnancies
 *   (Dossier). Default is `full` so standalone renders stay complete.
 */
export function PregnancySection({
  rt,
  session,
  patient,
  onOpenEncounter,
  onChanged,
  depth = 'full',
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  onOpenEncounter: (encounter: Encounter, pregnancy: Pregnancy) => void
  /** A pregnancy was opened, corrected or closed here. */
  onChanged?: () => void
  depth?: 'summary' | 'full'
}) {
  const [opening, setOpening] = useState(false)
  const [closing, setClosing] = useState(false)
  const [correcting, setCorrecting] = useState(false)
  const [carnet, setCarnet] = useState<CarnetData | null>(null)

  // One read for the whole section, so the ongoing pregnancy, its visits and the past pregnancies
  // always come from the same moment. `current: null` = genuinely none ongoing — which the section
  // only says once the read has settled, and never after a failed one.
  const loadPregnancies = useCallback(async () => {
    const [cur, all, site] = await Promise.all([
      getCurrentPregnancy(rt.db, rt.repos, patient.id),
      listPregnancies(rt.db, rt.repos, patient.id),
      loadSite(rt.db),
    ])
    return {
      site,
      current: cur ?? null,
      history: all.filter((p) => p.status !== 'ongoing'),
      encounters: cur
        ? await listEncounters(
            rt.db,
            rt.repos,
            patient.id,
            cur.id,
            encounterListAccessForSession(session),
          )
        : [],
    }
  }, [rt, patient.id, session])
  const { data, loadError, reload } = useLoadable(loadPregnancies)

  const openCarnet = useCallback(async () => {
    if (!data?.current) return
    const [obs, loadedSite] = await Promise.all([
      pregnancyObservations(rt.db, rt.repos, data.current.id),
      loadSite(rt.db),
    ])
    setCarnet(
      buildCarnet({
        siteName: loadedSite?.name ?? '',
        patient,
        pregnancy: data.current,
        encounters: data.encounters,
        observations: obs,
        at: nowIso(),
      }),
    )
  }, [data, rt, patient])

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (data == null) return <ListSkeleton rows={3} />
  const { site, current, history, encounters } = data

  const today = todayLocalIso()
  // A man or a newborn is not offered "open a pregnancy"; a pregnancy already recorded still shows.
  const canCarryPregnancy = isEligible(PREGNANCY_ELIGIBILITY, patient, new Date(nowIso()))
  const schedule = resolveSchedule(site)
  const completedCodes = encounters
    .filter((e) => e.status === 'finished')
    .map((e) => localCodeOf(e.type) ?? '')
    .filter(Boolean)
  const calendar = current?.lmp ? buildCareCalendar(current.lmp, schedule, completedCodes, today) : []

  return (
    <div className="flex flex-col gap-4">
      {current ? (
        <OngoingPregnancy
          pregnancy={current}
          today={today}
          onClose={() => setClosing(true)}
          onPrint={depth === 'full' ? () => void openCarnet() : undefined}
          onCorrectLmp={() => setCorrecting(true)}
        />
      ) : opening ? (
        <OpenPregnancyForm
          termDays={resolveTermDays(site)}
          onCancel={() => setOpening(false)}
          onSubmit={async (input) => {
            await openPregnancy(rt.db, rt.repos, patient.id, input, session.ctx)
            setOpening(false)
            onChanged?.()
            await reload()
          }}
        />
      ) : canCarryPregnancy ? (
        <section className="flex flex-wrap items-center justify-between gap-3 py-2">
          <p className="flex items-center gap-2 text-sm text-muted">
            <Baby size={16} aria-hidden className="shrink-0" />
            {S.pregnancy.none}
          </p>
          <Button variant="secondary" onPress={() => setOpening(true)}>
            <Plus size={16} aria-hidden /> {S.pregnancy.open}
          </Button>
        </section>
      ) : null}

      {correcting && current ? (
        <CorrectLmpForm
          pregnancy={current}
          onCancel={() => setCorrecting(false)}
          onSubmit={async (lmp) => {
            await correctLmp(rt.db, rt.repos, current.id, lmp, session.ctx, resolveTermDays(site))
            setCorrecting(false)
            onChanged?.()
            await reload()
          }}
        />
      ) : null}

      {closing && current ? (
        <ClosePregnancyForm
          onCancel={() => setClosing(false)}
          onSubmit={async (input) => {
            await closePregnancy(rt.db, rt.repos, current.id, input, session.ctx)
            setClosing(false)
            onChanged?.()
            await reload()
          }}
        />
      ) : null}

      {depth === 'full' && current && calendar.length > 0 ? (
        <CareCalendar milestones={calendar} />
      ) : null}

      {depth === 'full' && current ? (
        <EncounterList encounters={encounters} onOpen={(e) => onOpenEncounter(e, current)} />
      ) : null}

      {depth === 'full' && current ? (
        <LongitudinalView rt={rt} session={session} pregnancy={current} />
      ) : null}
      {depth === 'full' && history.length > 0 ? <PregnancyHistory items={history} /> : null}
      {carnet ? <PrintCarnet data={carnet} onClose={() => setCarnet(null)} /> : null}
    </div>
  )
}
