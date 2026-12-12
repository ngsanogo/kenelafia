import type { AdministrativeGender } from '@kenelafia/domain/entities'

/**
 * What the chart knows about pregnancies and deliveries for this patient.
 *
 * `pending` — the read has not answered yet. A male chart stays without the Delivery tab
 * so the tab does not flash on and off.
 * `present` — at least one pregnancy or delivery exists, so the record must stay reachable.
 * `absent` — the read succeeded and found neither.
 * `unreadable` — the read failed. Hiding the tab would hide a labour we could not check.
 */
export type ObstetricKnowledge = 'pending' | 'present' | 'absent' | 'unreadable'

/** Top-level sections of the patient chart, in the order a consultation actually uses them. */
export type ChartTabId =
  | 'resume'
  | 'clinical'
  | 'prescriptions'
  | 'imaging'
  | 'delivery'
  | 'identity'
  | 'appointments'
  | 'documents'
  | 'billing'

export interface ChartTabSpec {
  id: ChartTabId
  /** First tab of the folder group (identity, appointments, papers, billing). Draws a break before it. */
  groupStart?: boolean
}

/**
 * Delivery is a patients-module surface — a maternity cabinet needs it.
 * It is not a tab on every chart: a male patient with no pregnancy and no delivery does not
 * have a labour to open. `other` and `unknown` keep the tab, because guessing from the sex
 * field would hide a birth. `pinned` keeps a deep link (the labour ward) on screen even
 * before the read returns.
 */
export function showDeliveryTab(input: {
  clinicalReader: boolean
  gender: AdministrativeGender
  obstetric: ObstetricKnowledge
  pinned: boolean
}): boolean {
  if (!input.clinicalReader) return false
  if (input.gender !== 'male') return true
  if (input.pinned) return true
  return input.obstetric === 'present' || input.obstetric === 'unreadable'
}

/**
 * Visit tabs first (what the consultation opens), then the folder (who the person is,
 * when they come back, the papers, the bill). Each flag is already the AND of "module on"
 * and "this reader may see it" — this function only orders them. A reader who may not read the
 * clinical record (the desk, the till) has no visit tab at all: the chart opens on the folder.
 *
 * Résumé holds who the person is + visit launcher + slim pregnancy strip + pathway + trends +
 * allergies. `clinical` ("Dossier") holds pregnancy detail (calendar, carnet, visits, history)
 * plus the slower lists (history, problems, acts, immunizations, timeline) so the overview stays
 * short enough to start care from.
 */
export function chartTabSpecs(flags: {
  /** Résumé: every panel on it is clinical. */
  summary: boolean
  clinical: boolean
  prescriptions: boolean
  imaging: boolean
  delivery: boolean
  /** The agenda module: a facility that does not run it has no appointments to show or book. */
  appointments: boolean
  documents: boolean
  billing: boolean
}): ChartTabSpec[] {
  const visit: ChartTabId[] = flags.summary ? ['resume'] : []
  if (flags.clinical) visit.push('clinical')
  if (flags.prescriptions) visit.push('prescriptions')
  if (flags.imaging) visit.push('imaging')
  if (flags.delivery) visit.push('delivery')

  const folder: ChartTabId[] = ['identity']
  if (flags.appointments) folder.push('appointments')
  if (flags.documents) folder.push('documents')
  if (flags.billing) folder.push('billing')

  return [
    ...visit.map((id) => ({ id })),
    // The break sits between the two groups; a folder that opens the strip needs none.
    ...folder.map((id, index) => ({ id, groupStart: index === 0 && visit.length > 0 })),
  ]
}
