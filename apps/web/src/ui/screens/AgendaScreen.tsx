import { AgendaView } from '@/ui/agenda/AgendaView'
import type { ModuleScreenProps } from '@/ui/modules/contract'

/** Agenda module: maps AgendaView callbacks to Workspace navigation. */
export function AgendaScreen({ rt, session, nav }: ModuleScreenProps) {
  return (
    <AgendaView
      rt={rt}
      session={session}
      onOpenPatient={(id) => nav.dispatch({ kind: 'open-patient', patientId: id })}
      onStartAppointment={(appointment, patient, programId) =>
        nav.dispatch({ kind: 'start-appointment', appointment, patient, programId })
      }
    />
  )
}
