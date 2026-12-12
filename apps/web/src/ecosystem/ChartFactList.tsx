import type { ChartFact, ChartMedicine, EstablishmentRecord } from '@kenelafia/api-contract'
import type { MedicationLine, Prescription } from '@kenelafia/domain/entities'
import { prescriptionStanding } from '@kenelafia/domain/prescription'
import { Lock } from 'lucide-react'
import { nowIso } from '@/core/clock'
import { S, fmt } from '@/i18n'
import { formatRecordedDate, formatTime } from '@/ui/agenda/agendaFormat'
import { medicationDetails, prescriptionStandingLabel } from '@/ui/patient/prescriptionText'

function kindLabel(kind: ChartFact['kind']): string {
  return S.ecosystem.kinds[kind]
}

function statusLabel({ status, medicines, at }: ChartFact): string | null {
  if (!status) return null
  if (medicines) {
    const prescription = {
      status: (status === 'superseded' ? 'active' : status) as Prescription['status'],
      prescribedAt: at,
      lines: medicines as MedicationLine[],
    }
    return prescriptionStandingLabel(
      prescriptionStanding(prescription, status === 'superseded', nowIso()),
    )
  }
  const labels = S.ecosystem.status as Record<string, string>
  return labels[status] ?? null
}

/**
 * Timed grant end on the clinician shared view. Date and time — a 24h grant ends at the minute given.
 */
function grantExpiryNote(place: EstablishmentRecord): string | null {
  if (place.grantExpiresAt === undefined) return null
  if (place.grantExpiresAt === null) return S.ecosystem.sharedGrantedUntilRevoked
  return fmt(S.ecosystem.sharedGrantedUntil, {
    date: formatRecordedDate(place.grantExpiresAt),
    time: formatTime(place.grantExpiresAt),
  })
}

/**
 * The allergies known at one establishment, ahead of what was done there: among the dated acts, the
 * one fact to read before prescribing sits wherever the day it was noted puts it.
 *
 * None shown is not "none known", so the list says nothing then.
 */
function KnownAllergies({ facts }: { facts: ChartFact[] }) {
  if (facts.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <p className="font-semibold text-alert">{S.ecosystem.allergies}</p>
      <ul className="flex list-disc flex-col gap-1 pl-4 text-ink">
        {facts.map((fact) => {
          const status = fact.status
            ? (S.ecosystem.allergyStatus as Record<string, string>)[fact.status]
            : undefined
          return (
            <li key={fact.entityId} className="break-words">
              <span className="font-medium">{fact.title}</span>
              {fact.detail ? `, ${fact.detail}` : null}
              {status ? <span className="text-muted"> · {status}</span> : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Medicines({ medicines }: { medicines: ChartMedicine[] }) {
  return (
    <ul className="mb-2 flex flex-col gap-2">
      {medicines.map((medicine, i) => {
        const details = medicationDetails(medicine as MedicationLine)
        return (
          <li key={i} className="break-words text-ink">
            <p className="font-medium">{medicine.label}</p>
            {medicine.dosage ? <p>{medicine.dosage}</p> : null}
            {details ? <p className="text-sm text-muted">{details}</p> : null}
            {medicine.instructions ? (
              <p className="text-sm text-muted">{medicine.instructions}</p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/**
 * Record facts grouped by establishment (date then act). Text size inherited from the host screen.
 */
export function ChartFactList({
  establishments,
  showSensitive,
  headingLevel = 'h3',
}: {
  establishments: EstablishmentRecord[]
  /** The patient's own record shows a sensitive visit. A grant never receives one. */
  showSensitive: boolean
  /** `h2` when the list is the page's main content (the patient's record), `h3` inside a section. */
  headingLevel?: 'h2' | 'h3'
}) {
  const Heading = headingLevel
  return (
    <div className="flex flex-col gap-8">
      {establishments.map((place) => {
        const expiry = grantExpiryNote(place)
        const allergies = place.facts.filter((fact) => fact.kind === 'allergy')
        const acts = place.facts.filter((fact) => fact.kind !== 'allergy')
        return (
          <section key={place.siteId} className="flex flex-col gap-3">
            <div>
              <Heading
                className={`font-semibold break-words text-ink ${headingLevel === 'h2' ? 'text-lg' : 'text-base'}`}
              >
                {place.siteName}
              </Heading>
              {expiry ? <p className="text-sm text-muted">{expiry}</p> : null}
            </div>
            <KnownAllergies facts={allergies} />
            {place.facts.length === 0 ? (
              <p className="text-muted">{S.ecosystem.emptyRecord}</p>
            ) : acts.length === 0 ? null : (
              <ul className="flex flex-col gap-4">
                {acts.map((fact) => {
                  const status = statusLabel(fact)
                  return (
                    <li
                      key={fact.entityId}
                      className="flex flex-col sm:grid sm:grid-cols-[8rem_1fr] sm:items-baseline sm:gap-x-4"
                    >
                      <p className="text-sm text-muted tabular-nums">{formatRecordedDate(fact.at)}</p>
                      <div className="min-w-0">
                        {fact.medicines?.length ? (
                          <Medicines medicines={fact.medicines} />
                        ) : (
                          <>
                            <p className="font-medium break-words text-ink">
                              {fact.title || kindLabel(fact.kind)}
                            </p>
                            {fact.detail ? <p className="break-words text-ink">{fact.detail}</p> : null}
                          </>
                        )}
                        <p className="text-sm text-muted">
                          {kindLabel(fact.kind)}
                          {status ? ` · ${status}` : ''}
                        </p>
                        {showSensitive && fact.sensitive ? (
                          <p className="mt-1 flex items-start gap-1 text-sm text-warn">
                            <span className="flex h-5 shrink-0 items-center">
                              <Lock size={14} aria-hidden />
                            </span>
                            <span>{S.ecosystem.sensitive}</span>
                          </p>
                        ) : null}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}
