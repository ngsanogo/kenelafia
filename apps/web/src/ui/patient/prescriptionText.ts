import type { MedicationLine } from '@kenelafia/domain/entities'
import type { PrescriptionStanding } from '@kenelafia/domain/prescription'
import { S, fmt } from '@/i18n'

export function prescriptionStandingLabel(standing: PrescriptionStanding): string {
  const T = S.prescription
  if (standing === 'ongoing') return T.statusActive
  if (standing === 'ended') return T.statusEnded
  if (standing === 'dispensed') return T.statusCompleted
  return standing === 'cancelled' ? T.statusCancelled : T.supersededBadge
}

/** What the prescriber wrote beside the posology: route, frequency, duration, quantity, as needed. */
export function medicationDetails(line: MedicationLine): string {
  const T = S.prescription
  const parts: string[] = []
  if (line.route) parts.push(T.routes[line.route])
  if (line.frequency?.trim()) parts.push(line.frequency.trim())
  if (typeof line.durationDays === 'number' && line.durationDays > 0) {
    parts.push(`${line.durationDays} ${T.durationUnit}`)
  }
  if (typeof line.quantity === 'number' && line.quantity > 0) {
    parts.push(`${T.qtyShort} ${line.quantity}`)
  }
  if (line.asNeeded) {
    parts.push(
      line.asNeededReason
        ? fmt(T.asNeededShortWithReason, { reason: line.asNeededReason })
        : T.asNeededShort,
    )
  }
  return parts.join(' · ')
}
