import type { SyncMeta } from '@kenelafia/domain/syncMeta'
import {
  CODE_SYSTEM,
  EXTENSION,
  igProfileUri,
  type IgProfileName,
} from '@kenelafia/domain/fhir/namespace'
import type { MedicationRoute } from '@kenelafia/domain/entities'
import { getAnswer } from '@/clinical/registry'
import { conceptLabel } from '@/clinical/conceptNames'
import type {
  FhirBundle,
  FhirBundleEntry,
  FhirCodeableConcept,
  FhirExtension,
  FhirReference,
  FhirResource,
} from './types'

export const ref = (resource: string, id: string): FhirReference => ({ reference: `${resource}/${id}` })

/** Common extensions carrying sync metadata (HLC, tombstone, per-field LWW fieldMeta). */
/**
 * Takes `SyncMeta` rather than a union of the seven kinds that happen to call it today. It reads
 * only `updatedAtHlc`, `deletedAt` and `fieldMeta` — all framework fields — so the union was
 * enumerating callers, not constraining behaviour, and every new entity had to be appended to it.
 */
export function syncExtensions(e: SyncMeta): FhirExtension[] {
  const ext: FhirExtension[] = [{ url: EXTENSION.hlc, valueString: e.updatedAtHlc }]
  if (e.deletedAt) ext.push({ url: EXTENSION.tombstone, valueDateTime: e.deletedAt })
  // fieldMeta (per-field LWW) — non-negotiable sync-ready: without it, future per-field merge cannot
  // reconstruct write authority. Emitted as COMPOSITE extension: one
  // sub-extension per field (url = field name) carrying its HLC + last-write deviceId.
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

export const meta = (e: { version: number; updatedAt: string }) => ({
  versionId: String(e.version),
  lastUpdated: e.updatedAt,
})

/**
 * Display label of a coded answer FOR AN EXPORT: resolved through the concept's own names, or
 * `undefined`. Deliberately NOT `answerLabel`, whose `?? code` fallback is right for a screen and
 * wrong here — a machine receiver cannot tell a fabricated label from a real one.
 */
export function answerFhirLabel(valueSetId: string, code: string): string | undefined {
  const answer = getAnswer(valueSetId, code)
  return answer ? conceptLabel(answer) : undefined
}

export function toFhirConcept(c: {
  coding: { system: string; code: string; display?: string }[]
  text?: string
}): FhirCodeableConcept {
  return {
    coding: c.coding.map((x) => ({ system: x.system, code: x.code, display: x.display })),
    text: c.text,
  }
}

/** Bundle entry as stable-UUID PUT (idempotent upsert, no placeholder resolution). SSOT entry format. */
export function fhirEntry(r: FhirResource): FhirBundleEntry {
  return {
    fullUrl: `urn:uuid:${r.id}`,
    resource: r,
    request: { method: 'PUT', url: `${r.resourceType}/${r.id}` },
  }
}

/**
 * Wraps entries in a transaction Bundle under a NAMED + VERSIONED IG profile. The profile URI is
 * built by `igProfileUri` (SSOT in `domain/fhir/namespace`) and its contract is the written
 * `docs/fhir/conformance-profile.md` — a receiver reads `meta.profile` to know what to
 * expect, and a test pins the emitted URI to the document.
 */
export function transactionBundle(entries: FhirBundleEntry[], profile: IgProfileName): FhirBundle {
  return {
    resourceType: 'Bundle',
    type: 'transaction',
    meta: { profile: [igProfileUri(profile)] },
    entry: entries,
  }
}

/**
 * FHIR route `CodeableConcept`: the local route code only.
 *
 * SNOMED CT fully specified names and concept ids are not emitted. Using them in a shipped product
 * requires a SNOMED International affiliate licence this repository does not hold.
 */
export function routeCodeableConcept(route: MedicationRoute): FhirCodeableConcept {
  return { coding: [{ system: CODE_SYSTEM.route, code: route }] }
}
