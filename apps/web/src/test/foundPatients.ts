import type { Patient } from '@kenelafia/domain/entities'
import type { PatientSearch } from '@/repo/patientIndex'

/** What the patient index answers when these records have every word typed. */
export const foundPatients = (...patients: Patient[]): PatientSearch => ({
  patients,
  closest: false,
  more: false,
})
