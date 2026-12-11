import { useCallback, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { TodayAppointments } from '@/ui/home/TodayAppointments'
import { WorklistPanel } from '@/ui/home/WorklistPanel'
import { RegisterPanel } from '@/ui/home/RegisterPanel'
import { CashDeskCard } from '@/ui/home/CashDeskCard'
import { Alert } from '@/ui/common/primitives'
import { resolveModuleFlags } from '@kenelafia/api-contract'
import { storagePressure, isStoragePressured } from '@/app/persist'
import { S } from '@/i18n'
import { todayLocalIso } from '@/core/clock'
import { formatDayLong } from '@/ui/agenda/agendaFormat'
import { listStaff, performsVisits } from '@/auth/practitioners'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { enabledPrograms } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import { sessionCan } from '@/auth/session'
import { ImagingResultsToRead } from '@/ui/home/ImagingResultsToRead'
import { VerificationDocumentsPanel } from '@/ui/settings/VerificationDocumentsPanel'
import { canDepositVerificationDocuments } from '@/ui/settings/verificationDesk'
import { checkInAppointment, markNoShowAppointment } from '@/repo/appointments'
import { GettingStartedPanel } from '@/ui/home/GettingStartedPanel'
import type { StartStepTarget } from '@/ui/home/gettingStarted'

/**
 * Front-desk home (outside the module registry): today's appointments, worklists, storage pressure,
 * consultation register. IT chrome stays in Settings; SNIS/research are their own modules.
 */
export function HomeScreen({
  rt,
  site,
  session,
  storage,
  nav,
  onOpenSettings,
}: ModuleScreenProps & {
  /** Jump to a Settings section (getting-started steps). */
  onOpenSettings?: (section: string) => void
}) {
  const pressure = storagePressure(storage)
  const storageWarn = isStoragePressured(pressure)
  const flags = resolveModuleFlags(site)
  // Desk/till see the day; only clinical:write starts a visit.
  const canStartVisit = sessionCan(session, 'clinical:write')
  const canCheckIn = sessionCan(session, 'appointment:write')
  const canMarkNoShow = sessionCan(session, 'appointment:write')
  const canOpenAgenda = sessionCan(session, 'patient:read')
  // A clinician's day opens on their own patients, chart or not.
  const receivesPatients = performsVisits(session.user)
  // Billing without clinical write: cash desk first.
  const collects =
    flags.billing && sessionCan(session, 'billing:manage') && !sessionCan(session, 'clinical:write')
  const openPatient = (id: string) => nav.dispatch({ kind: 'open-patient', patientId: id })
  const today = todayLocalIso()
  // Full name: many accounts start with a title ("Dr …"), so a first-token greeting reads wrong.
  const displayName = session.user.name.trim() || session.user.name
  // Unverified practices need a justificatif before public booking; surface deposit here because
  // the people who answer for it often never open Settings.
  const showVerificationDesk =
    site.verified !== true && canDepositVerificationDocuments(session, site.siteId)

  const [practitionerNames, setPractitionerNames] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  )
  const loadPractitioners = useCallback(async () => {
    if (!flags.agenda) {
      setPractitionerNames(new Map())
      return
    }
    // All staff names: a visit stores whoever had it, not only who receives patients.
    const staff = await listStaff(rt)
    setPractitionerNames(new Map(staff.map((u) => [u.id, u.name])))
  }, [rt, flags.agenda])
  useLoadEffect(loadPractitioners)

  return (
    // pb-28: room for a two-line install banner, same reserve as the sign-in doors.
    <div className="flex flex-col gap-8 pb-28">
      <header>
        <h1 className="text-xl font-semibold text-ink">{S.dashboard.greeting(displayName)}</h1>
        <p className="mt-1 text-sm text-muted first-letter:uppercase">{formatDayLong(today)}</p>
      </header>

      {storageWarn && pressure ? (
        <Alert
          tone="warn"
          role="alert"
          icon={<AlertTriangle size={16} className="text-warn" aria-hidden />}
        >
          {S.home.storagePressure(Math.round(pressure.ratio * 100))}
        </Alert>
      ) : null}

      {sessionCan(session, 'settings:write') && onOpenSettings ? (
        <GettingStartedPanel
          rt={rt}
          session={session}
          site={site}
          onOpen={(target: StartStepTarget) =>
            target.kind === 'settings' ? onOpenSettings(target.section) : nav.goTo(target.module)
          }
        />
      ) : null}

      {showVerificationDesk ? (
        <VerificationDocumentsPanel siteId={site.siteId} verified={false} />
      ) : null}

      {collects ? (
        <CashDeskCard
          rt={rt}
          dispensing={sessionCan(session, 'pharmacy:write')}
          onOpenCashDesk={() => nav.goTo('billing')}
        />
      ) : null}

      {flags.agenda ? (
        <TodayAppointments
          rt={rt}
          myUserId={receivesPatients ? session.user.id : undefined}
          practitionerNames={practitionerNames}
          sitePrograms={site.enabledPrograms}
          onOpenPatient={openPatient}
          onOpenAgenda={canOpenAgenda ? () => nav.goTo('agenda') : undefined}
          onStartAppointment={
            canStartVisit
              ? (appointment, patient) =>
                  nav.dispatch({
                    kind: 'start-appointment',
                    appointment,
                    patient,
                    programId: appointment.programId as ProgramId,
                  })
              : undefined
          }
          onCheckIn={
            canCheckIn && !canStartVisit
              ? async (appointment) => {
                  await checkInAppointment(rt.db, rt.repos, appointment.id, session.ctx)
                }
              : undefined
          }
          onMarkNoShow={
            canMarkNoShow
              ? async (appointment) => {
                  await markNoShowAppointment(rt.db, rt.repos, appointment.id, session.ctx)
                }
              : undefined
          }
        />
      ) : null}

      {flags.imaging && sessionCan(session, 'imaging:write') ? (
        <ImagingResultsToRead
          rt={rt}
          session={session}
          onOpenPatient={(patientId) =>
            nav.dispatch({ kind: 'open-patient', patientId, tab: 'imaging' })
          }
        />
      ) : null}

      <WorklistPanel
        rt={rt}
        session={session}
        agenda={flags.agenda}
        billing={flags.billing}
        recallsBySms={site.sms?.enabled === true && Boolean(site.sms.recall)}
        onOpenPatient={openPatient}
        onOpenInvoice={(invoiceId) => nav.dispatch({ kind: 'open-invoice', invoiceId })}
      />

      {/* CPN register only where the chart is kept and antenatal care is enabled. */}
      {flags.record && enabledPrograms(site.enabledPrograms).some((p) => p.id === 'cpn') ? (
        <RegisterPanel rt={rt} site={site} />
      ) : null}
    </div>
  )
}
