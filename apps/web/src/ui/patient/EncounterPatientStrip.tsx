import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'
import { PatientIdentityBanner } from './PatientIdentityBanner'
import {
  PatientClinicalContextLine,
  clinicalContextAllergyCount,
  usePatientClinicalContext,
} from './PatientClinicalContextLine'
import { useMediaQuery } from '@/ui/common/useMediaQuery'

/** Visit identity band plus clinical line — stays in view while filling the form. */
export function EncounterPatientStrip({
  rt,
  patient,
  changes,
}: {
  rt: AppRuntime
  patient: Patient
  /** Moves when the visit has written to the record what this band shows. */
  changes?: number
}) {
  const context = usePatientClinicalContext(rt, patient.id, changes)
  const wide = useMediaQuery('(min-width: 40rem)', true)
  const clinicalLine = (
    <PatientClinicalContextLine patient={patient} state={context} embeddedInBand={wide} />
  )

  const band = (
    <PatientIdentityBanner
      patient={patient}
      hasOngoingPregnancy={context.hasOngoingPregnancy}
      activeAllergyCount={clinicalContextAllergyCount(context)}
    >
      {wide ? clinicalLine : null}
    </PatientIdentityBanner>
  )
  return wide ? (
    band
  ) : (
    <>
      {band}
      {clinicalLine}
    </>
  )
}
