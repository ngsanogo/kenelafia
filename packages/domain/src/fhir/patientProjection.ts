import type { Patient } from '../entities'
import type { SyncMeta } from '../syncMeta'
import { CODE_SYSTEM, EXTENSION, identifierSystemUri } from './namespace'

interface FhirReference {
  reference: string
}

export interface FhirExtension {
  url: string
  valueString?: string
  valueDate?: string
  valueCode?: string
  valueDateTime?: string
  valueReference?: FhirReference
  extension?: FhirExtension[]
}

export interface FhirResource {
  resourceType: string
  id: string
  meta?: { versionId?: string; lastUpdated?: string }
  extension?: FhirExtension[]
  [key: string]: unknown
}

/** Common extensions carrying sync metadata (HLC, tombstone, per-field LWW fieldMeta). */
function syncExtensions(e: SyncMeta): FhirExtension[] {
  const ext: FhirExtension[] = [{ url: EXTENSION.hlc, valueString: e.updatedAtHlc }]
  if (e.deletedAt) ext.push({ url: EXTENSION.tombstone, valueDateTime: e.deletedAt })
  if (e.fieldMeta && Object.keys(e.fieldMeta).length > 0) {
    ext.push({
      url: EXTENSION.fieldMeta,
      extension: Object.entries(e.fieldMeta).map(([field, m]) => ({
        url: field,
        extension: [
          { url: 'hlc', valueString: m.hlc },
          { url: 'deviceId', valueString: m.deviceId },
        ],
      })),
    })
  }
  return ext
}

const meta = (e: { version: number; updatedAt: string }) => ({
  versionId: String(e.version),
  lastUpdated: e.updatedAt,
})

/** `deceased[x]` choice: dateTime when a date is known, boolean otherwise, nothing when unrecorded. */
function deceasedFhir(p: Patient): { deceasedDateTime: string } | { deceasedBoolean: boolean } | object {
  if (p.deceasedDateTime) return { deceasedDateTime: p.deceasedDateTime }
  if (p.deceasedBoolean != null) return { deceasedBoolean: p.deceasedBoolean }
  return {}
}

/**
 * The birth date as it was given. The record completes a partial one to a full day, to sort and to
 * compute an age; sent as is, « born in 1990 » would leave as 1 July 1990 and a receiver would match
 * identities on a day nobody gave. FHIR takes a year or a year and a month.
 */
function birthDateFhir(p: Patient): string {
  if (p.birthDatePrecision === 'month') return p.birthDate.slice(0, 7)
  if (p.birthDatePrecision === 'year' || p.birthDatePrecision === 'estimated-age')
    return p.birthDate.slice(0, 4)
  return p.birthDate
}

const ALLERGY_SUMMARY_SUFFIX = '-allergy-summary'

/**
 * The id of the `AllergyIntolerance` made from the identity form's free text. Derived from the
 * patient's, and the same from a workstation and from the server, so that whoever receives it twice
 * replaces the first.
 */
export const allergySummaryId = (patientId: string): string => `${patientId}${ALLERGY_SUMMARY_SUFFIX}`

/** The patient an {@link allergySummaryId} names, or null when the id is of another shape. */
export const patientOfAllergySummary = (resourceId: string): string | null =>
  resourceId.endsWith(ALLERGY_SUMMARY_SUFFIX)
    ? resourceId.slice(0, -ALLERGY_SUMMARY_SUFFIX.length)
    : null

export function patientToFhir(p: Patient): FhirResource {
  return {
    resourceType: 'Patient',
    id: p.id,
    meta: meta(p),
    extension: [...syncExtensions(p), { url: EXTENSION.siteId, valueString: p.siteId }],
    // Facility record number first; outside identifiers name their issuer.
    identifier: [
      { system: `${CODE_SYSTEM.local}/readable-id`, value: p.readableId },
      ...(p.identifiers ?? []).map((id) => ({
        type: id.name ? { text: id.name } : undefined,
        system: identifierSystemUri(id.system, p.siteId),
        value: id.value,
      })),
    ],
    name: [{ family: p.family, given: p.given }],
    gender: p.gender,
    birthDate: birthDateFhir(p),
    telecom: p.phone ? [{ system: 'phone', value: p.phone }] : undefined,
    ...deceasedFhir(p),
    active: p.deletedAt == null && p.active !== false,
  }
}
