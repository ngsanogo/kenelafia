import { useEffect, useState } from 'react'
import { linkAppointmentToVisit } from '@/repo/appointments'
import { reportEvent } from '@/core/observability'
import { sessionCan } from '@/auth/session'
import { ArrowLeft } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Encounter, Patient, Pregnancy } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { ModuleNav } from '@/ui/modules/contract'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { userFacingError } from '@/ui/common/errorMessage'
import { resolveForm } from './encounter/resolveForm'
import { StartVisit } from './encounter/StartVisit'
import { VisitForm } from './encounter/VisitForm'
import { beginVisit, visitNeedsSetup } from './encounter/beginVisit'
import { findOpenEncounter } from '@/repo/clinical'
import { todayLocalIso } from '@/core/clock'

/**
 * Consultation screen (form engine, prefill, alerts, append-only persist). CPN opens a setup step;
 * other programmes go straight to the form — "Démarrer" must not hit a date-only gate.
 */
export function EncounterScreen({
  rt,
  session,
  nav,
  patient,
  pregnancy,
  initialEncounter,
  programId: programIdProp = 'cpn',
  sourceAppointmentId,
  onBack,
  onDone,
}: {
  rt: AppRuntime
  session: Session
  nav?: ModuleNav
  patient: Patient
  pregnancy?: Pregnancy
  initialEncounter?: Encounter
  programId?: ProgramId
  /** Source appointment — marked completed on close. */
  sourceAppointmentId?: string
  onBack: () => void
  onDone: () => void
}) {
  const pid = programIdProp
  const formDef = resolveForm(pid)
  const [encounter, setEncounter] = useState<Encounter | null>(initialEncounter ?? null)
  // Resume today's open visit for this clinician before any setup (else CPN starts a second).
  const [lookedForOpen, setLookedForOpen] = useState(initialEncounter != null)
  useEffect(() => {
    if (lookedForOpen) return
    let cancelled = false
    void findOpenEncounter(rt.db, rt.repos, {
      patientId: patient.id,
      practitionerId: session.ctx.userId,
      day: todayLocalIso(),
      programId: pid,
    }).then(
      (open) => {
        if (cancelled) return
        if (open) setEncounter(open)
        setLookedForOpen(true)
      },
      // On read failure, proceed; `beginVisit` checks again before write.
      () => {
        if (!cancelled) setLookedForOpen(true)
      },
    )
    return () => {
      cancelled = true
    }
  }, [lookedForOpen, rt, patient.id, session.ctx.userId, pid])

  const encounterId = encounter?.id
  const canLink = sessionCan(session, 'appointment:write')
  useEffect(() => {
    if (!encounterId || !sourceAppointmentId || !canLink) return
    void linkAppointmentToVisit(rt.db, rt.repos, sourceAppointmentId, encounterId, session.ctx).catch(
      (e: unknown) => {
        // Visit stays open; a failed link only leaves the register showing "waiting".
        reportEvent('appointment.visit_link_failed', {
          errorName: e instanceof Error ? e.name : 'Other',
        })
      },
    )
  }, [encounterId, sourceAppointmentId, canLink, rt, session.ctx])

  if (!encounter) {
    if (!lookedForOpen) return <ListSkeleton rows={4} />
    if (visitNeedsSetup(pid)) {
      return (
        <StartVisit
          rt={rt}
          session={session}
          patient={patient}
          pregnancy={pregnancy}
          programId={pid}
          formDef={formDef}
          onStarted={setEncounter}
          onBack={onBack}
        />
      )
    }
    return (
      <AutoStartVisit
        rt={rt}
        session={session}
        patient={patient}
        pregnancy={pregnancy}
        programId={pid}
        onStarted={setEncounter}
        onBack={onBack}
      />
    )
  }

  return (
    <VisitForm
      rt={rt}
      session={session}
      nav={nav}
      patient={patient}
      pregnancy={pregnancy}
      encounter={encounter}
      formDef={formDef}
      programId={pid}
      sourceAppointmentId={sourceAppointmentId}
      onBack={onBack}
      onDone={onDone}
    />
  )
}

/** Creates the encounter once for programmes with no pre-visit setup. */
function AutoStartVisit({
  rt,
  session,
  patient,
  pregnancy,
  programId,
  onStarted,
  onBack,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  pregnancy?: Pregnancy
  programId: ProgramId
  onStarted: (e: Encounter) => void
  onBack: () => void
}) {
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void beginVisit(rt, session, { patient, pregnancy, programId })
      .then((enc) => {
        if (!cancelled) onStarted(enc)
      })
      .catch((e) => {
        if (!cancelled) setError(userFacingError(e))
      })
    return () => {
      cancelled = true
    }
    // Once on mount — create when Démarrer was pressed, not on later prop changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (error) {
    return (
      <div className="flex flex-col gap-6">
        <Button variant="quiet" onPress={onBack} className="self-start">
          <ArrowLeft size={16} aria-hidden /> {S.common.back}
        </Button>
        <Alert tone="error" role="alert">
          {error}
        </Alert>
      </div>
    )
  }

  return <ListSkeleton rows={4} />
}
