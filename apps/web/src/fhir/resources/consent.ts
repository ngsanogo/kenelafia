import type { Consent, ConsentPurpose } from '@kenelafia/domain/entities'
import { getConsentPurpose } from '@kenelafia/domain/consent'
import { EXTENSION, CODE_SYSTEM } from '@kenelafia/domain/fhir/namespace'
import type { FhirExtension, FhirResource } from './types'
import { meta, ref, syncExtensions } from './common'

/**
 * HL7 `consentscope` for our purpose. Coarser than the local purpose catalog — `quality` and
 * `data-sharing` both land on `patient-privacy` because HL7 has no quality-reporting scope. The
 * precise purpose stays in `category` under `CODE_SYSTEM.consentPurpose`.
 */
function consentScopeCode(purpose: ConsentPurpose): 'treatment' | 'research' | 'patient-privacy' {
  if (purpose === 'care') return 'treatment'
  if (purpose === 'research') return 'research'
  return 'patient-privacy'
}

/**
 * Domain Consent → FHIR R4 `Consent`. Append-only history: each grant/revocation is its
 * own resource; `sourceReference` chains to the superseded decision when that id is in the bundle.
 *
 * `status` is the resource lifecycle (`active`, or `entered-in-error` when soft-deleted). The legal
 * permit/deny lives in `provision.type` — never collapsed into status (a refusal is an active
 * recorded decision, not an inactive Consent).
 *
 * ⛔ Honest incompleteness: free-text `note` has no R4 Consent element and is not invented as an
 * extension here; a later pass can carry it once a profiled extension is ratified.
 */
export function consentToFhir(c: Consent): FhirResource {
  const purposeDef = getConsentPurpose(c.purpose)
  const ext: FhirExtension[] = [...syncExtensions(c), { url: EXTENSION.siteId, valueString: c.siteId }]
  const res: FhirResource = {
    resourceType: 'Consent',
    id: c.id,
    meta: meta(c),
    extension: ext,
    status: c.deletedAt ? 'entered-in-error' : 'active',
    scope: {
      coding: [
        {
          system: 'http://terminology.hl7.org/CodeSystem/consentscope',
          code: consentScopeCode(c.purpose),
        },
      ],
    },
    category: [
      {
        coding: [
          {
            system: CODE_SYSTEM.consentPurpose,
            code: c.purpose,
            display: purposeDef?.label,
          },
        ],
        ...(c.scope ? { text: c.scope } : {}),
      },
    ],
    patient: ref('Patient', c.patientId),
    dateTime: c.effectiveDate,
    provision: {
      type: c.decision,
      period: { start: c.effectiveDate },
    },
  }
  if (c.studyId) {
    res.identifier = [
      {
        system: `${CODE_SYSTEM.local}/research-study`,
        value: c.studyId,
      },
    ]
  }
  if (c.supersedes) {
    res.sourceReference = ref('Consent', c.supersedes)
  }
  return res
}
