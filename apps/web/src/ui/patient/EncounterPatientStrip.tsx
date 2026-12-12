import type { Patient } from '@kenelafia/domain/entities'
import { PatientIdentityBanner } from './PatientIdentityBanner'
import {
  PatientClinicalContextLine,
  clinicalContextAllergyCount,
  type PatientClinicalContextState,
} from './PatientClinicalContextLine'
import { useMediaQuery } from '@/ui/common/useMediaQuery'

/**
 * Visit identity band plus clinical line — stays in view while filling the form. It grows when its
 * context is read: the screen reads it (`usePatientClinicalContext`) and opens its fields after.
 */
export function EncounterPatientStrip({
  patient,
  context,
}: {
  patient: Patient
  context: PatientClinicalContextState
}) {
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
