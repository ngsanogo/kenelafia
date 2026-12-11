import type { Patient } from '../entities'
import type { SyncMeta } from '../syncMeta'
import { CODE_SYSTEM, EXTENSION, IDENTIFIER_SYSTEM_URI } from './namespace'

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
        system: IDENTIFIER_SYSTEM_URI[id.system],
        value: id.value,
      })),
    ],
    name: [{ family: p.family, given: p.given }],
    gender: p.gender,
    birthDate: p.birthDate,
    telecom: p.phone ? [{ system: 'phone', value: p.phone }] : undefined,
    ...deceasedFhir(p),
    active: p.deletedAt == null && p.active !== false,
  }
}
