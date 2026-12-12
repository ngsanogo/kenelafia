import type { ChartFact, ChartFactKind, ChartMedicine } from './ecosystem.js'

/**
 * Which facts leave an establishment for the account or a grant. Local chart visibility is
 * the establishment's own DB. A grant omits sensitive visits; the patient's account sees all.
 */

export interface ActiveGrant {
  patientPersonId: string
  granteePersonId: string
  sourceSiteId: string
  /** ISO end of the grant when timed; null means until the patient revokes. */
  expiresAt?: string | null
}

/** True only for this patient, this clinician, and this source establishment. */
export function grantIsActive(
  grants: readonly ActiveGrant[],
  patientPersonId: string,
  granteePersonId: string,
  sourceSiteId: string,
): boolean {
  return grants.some(
    (grant) =>
      grant.patientPersonId === patientPersonId &&
      grant.granteePersonId === granteePersonId &&
      grant.sourceSiteId === sourceSiteId,
  )
}

/**
 * Facts a grant may carry. A sensitive visit, and everything recorded during it,
 * stays in the establishment that produced it until a finer grant exists.
 */
export function shareableFacts(facts: readonly ChartFact[]): ChartFact[] {
  const hiddenEncounters = new Set(
    facts.filter((fact) => fact.sensitive && fact.kind === 'encounter').map((fact) => fact.entityId),
  )
  return facts.filter((fact) => {
    if (fact.sensitive) return false
    if (fact.encounterId !== undefined && hiddenEncounters.has(fact.encounterId)) return false
    return true
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function clip(value: string): string {
  const trimmed = value.trim()
  return trimmed.length <= 240 ? trimmed : `${trimmed.slice(0, 237)}…`
}

function conceptText(value: unknown): string {
  if (!isRecord(value)) return ''
  const direct = text(value.text)
  if (direct) return direct
  const coding = value.coding
  if (!Array.isArray(coding) || !isRecord(coding[0])) return ''
  return text(coding[0].display)
}

function belongsTo(row: Record<string, unknown>, patientId: string): boolean {
  if (row.kind === 'Patient') return row.id === patientId
  return row.patientId === patientId
}

interface DraftFact {
  kind: ChartFactKind
  entityId: string
  at: string
  title: string
  detail: string
  encounterId?: string
  sensitive: boolean
  medicines?: ChartMedicine[]
  status?: string
}

/**
 * `whole`: never cut short. An allergy or a medicine past the limit would be missing with nothing to
 * say so.
 */
function draft(
  row: Record<string, unknown>,
  kind: ChartFactKind,
  at: string,
  title: string,
  detail: string,
  extra: {
    sensitive?: boolean
    status?: string
    whole?: boolean
    medicines?: ChartMedicine[]
  } = {},
): DraftFact | null {
  const entityId = text(row.id)
  if (!entityId || !at) return null
  const encounterId = text(row.encounterId)
  return {
    kind,
    entityId,
    at,
    title: extra.whole ? title : clip(title),
    detail: extra.whole ? detail : clip(detail),
    ...(encounterId ? { encounterId } : {}),
    sensitive: extra.sensitive === true,
    ...(extra.medicines ? { medicines: extra.medicines } : {}),
    ...(extra.status ? { status: extra.status } : {}),
  }
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function medicineOf(line: unknown): ChartMedicine | null {
  if (!isRecord(line)) return null
  // A line may hold its name in two parts, like the workstation reads it.
  const label = text(line.label) || [text(line.dci), text(line.strength)].filter(Boolean).join(' ')
  if (!label) return null
  const route = text(line.route)
  const frequency = text(line.frequency)
  const durationDays = positive(line.durationDays)
  const quantity = positive(line.quantity)
  const asNeededReason = text(line.asNeededReason)
  const instructions = text(line.instructions)
  const dose = isRecord(line.dose) ? line.dose : {}
  const amount = positive(dose.amount)
  const unit = text(dose.unit)
  const timesPerDay = positive(dose.timesPerDay)
  return {
    label,
    dosage: text(line.dosage),
    ...(route ? { route } : {}),
    ...(frequency ? { frequency } : {}),
    ...(durationDays ? { durationDays } : {}),
    ...(quantity ? { quantity } : {}),
    ...(line.asNeeded === true ? { asNeeded: true } : {}),
    ...(asNeededReason ? { asNeededReason } : {}),
    ...(instructions ? { instructions } : {}),
    ...(amount && unit && timesPerDay ? { dose: { amount, unit, timesPerDay } } : {}),
  }
}

/** A prescription in one text: each medicine beside its own posology. */
function medicinesText(medicines: readonly ChartMedicine[]): { title: string; detail: string } {
  const taking = (m: ChartMedicine) => [m.dosage, m.frequency].filter(Boolean).join(', ')
  if (medicines.length === 1) return { title: medicines[0].label, detail: taking(medicines[0]) }
  return {
    title: '',
    detail: medicines.map((m) => (taking(m) ? `${m.label} (${taking(m)})` : m.label)).join(' · '),
  }
}

function projectOne(
  row: Record<string, unknown>,
  supersededPrescriptions: ReadonlySet<string>,
): DraftFact | null {
  const kind = row.kind
  if (kind === 'Encounter') {
    if (row.status === 'cancelled') return null
    return draft(row, 'encounter', text(row.periodStart), conceptText(row.type), '', {
      sensitive: row.sensitive === true,
      status: text(row.status) || undefined,
    })
  }
  if (kind === 'Condition') {
    if (row.verificationStatus === 'entered-in-error' || row.verificationStatus === 'refuted')
      return null
    return draft(row, 'condition', text(row.recordedAt) || text(row.onsetDate), text(row.label), '', {
      status: text(row.clinicalStatus) || undefined,
    })
  }
  if (kind === 'Prescription') {
    const medicines = (Array.isArray(row.lines) ? row.lines : [])
      .map(medicineOf)
      .filter((medicine) => medicine !== null)
    const { title, detail } = medicinesText(medicines)
    // A superseded row can still be `active` on the wire; surface it as `superseded` instead.
    const status =
      row.status === 'active' && supersededPrescriptions.has(text(row.id))
        ? 'superseded'
        : text(row.status) || undefined
    return draft(row, 'prescription', text(row.prescribedAt), title, detail, {
      status,
      whole: true,
      medicines,
    })
  }
  if (kind === 'MedicationStatement') {
    if (row.status === 'entered-in-error') return null
    return draft(row, 'treatment', text(row.recordedAt), text(row.label), text(row.dosage), {
      status: text(row.status) || undefined,
      whole: true,
    })
  }
  if (kind === 'Procedure') {
    return draft(row, 'procedure', text(row.performedAt), text(row.label), '', {
      status: text(row.status) || undefined,
    })
  }
  if (kind === 'Immunization') {
    if (row.status === 'entered-in-error') return null
    return draft(row, 'immunization', text(row.administeredAt), text(row.label), '', {
      status: text(row.status) || undefined,
    })
  }
  if (kind === 'AllergyIntolerance') {
    if (row.verificationStatus === 'entered-in-error' || row.verificationStatus === 'refuted')
      return null
    const clinical = text(row.clinicalStatus)
    const unconfirmed = clinical === 'active' && row.verificationStatus === 'unconfirmed'
    return draft(row, 'allergy', text(row.recordedAt), text(row.allergenLabel), text(row.reaction), {
      status: unconfirmed ? 'unconfirmed' : clinical || undefined,
      whole: true,
    })
  }
  if (kind === 'Patient') {
    // The form says no date for it: the day it was last written is the latest it can be from.
    const summary = text(row.allergiesSummary)
    return summary
      ? draft(row, 'allergy', text(row.updatedAt), summary, '', { status: 'free-text', whole: true })
      : null
  }
  return null
}

/**
 * Project the decrypted rows of ONE patient at ONE establishment.
 * Rows that belong to someone else are dropped, even if the query was too wide.
 */
export function projectChartFacts(payloads: readonly unknown[], patientId: string): ChartFact[] {
  const rows = payloads.filter(
    (payload): payload is Record<string, unknown> => isRecord(payload) && belongsTo(payload, patientId),
  )
  // Same supersession rule as the workstation's `supersededPrescriptionIds`.
  const supersededPrescriptions = new Set(
    rows
      .filter((row) => row.kind === 'Prescription' && row.del !== 1)
      .map((row) => text(row.supersedes))
      .filter((id) => id.length > 0),
  )
  const drafts: DraftFact[] = []
  for (const row of rows) {
    const fact = projectOne(row, supersededPrescriptions)
    if (fact) drafts.push(fact)
  }
  const sensitiveEncounters = new Set(
    drafts.filter((fact) => fact.kind === 'encounter' && fact.sensitive).map((fact) => fact.entityId),
  )
  const facts: ChartFact[] = drafts.map((fact) => ({
    ...fact,
    sensitive:
      fact.sensitive || (fact.encounterId !== undefined && sensitiveEncounters.has(fact.encounterId)),
  }))
  facts.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.entityId < b.entityId ? -1 : 1))
  return facts
}
