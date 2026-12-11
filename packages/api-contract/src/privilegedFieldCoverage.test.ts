import { describe, expect, it } from 'vitest'
import { PRIVILEGED_FIELD_RULES, forbiddenFieldTransition } from './rbac.js'
import { ENTITY_CLEAR_KEYS, SEALED_PAYLOAD_META_KEYS } from './sealedCleartext.js'

/**
 * A server that cannot READ a field cannot POLICE it.
 *
 * The server sees the full CLEARTEXT patch beside `enc`, so a privileged-field rule is never
 * disarmed by a field being stripped from the wire. One redaction vector remains structurally out
 * of this layer's reach: a value hidden INSIDE `enc` (site-DEK sealed, opaque to the server). That
 * vector is closed on the CLIENT instead — `Repository.hydrate` refuses to let an envelope
 * override any clearKey, because the honest seal never contains one (`buildSealPayload`) and
 * clearKeys are exactly the server-policed fields. Two invariants remain worth pinning here:
 *  1. the rules fire on the REAL push-wire shape (a full patch beside `enc`), and
 *  2. the separation-of-duties fields stay in `ENTITY_CLEAR_KEYS`, because that table still governs
 *     the PULL wire and the workstation disk: a receiving workstation must be able to
 *     observe `reportSignature` / `coSignedBy` without opening the envelope, or a keyless station
 *     shows an unsigned report as signed.
 */

/**
 * Privileged fields deliberately absent from `ENTITY_CLEAR_KEYS`, with the clearKey that carries
 * the same act for keyless observers INSTEAD. An empty exemption is not allowed.
 */
const GATED_INDIRECTLY: Record<string, { via: string; because: string }> = {
  'ImagingOrder.reportConclusion': {
    via: 'status',
    because: 'clinical free text about the patient; the act that publishes it is status → reported',
  },
  'ImagingOrder.reportFindings': {
    via: 'status',
    because: 'clinical free text about the patient; the act that publishes it is status → reported',
  },
}

describe('privileged fields stay observable without the envelope', () => {
  it.each(PRIVILEGED_FIELD_RULES)(
    '$entity.$field is either a clearKey or explicitly gated another way',
    (rule) => {
      const clearKeys = ENTITY_CLEAR_KEYS[rule.entity]
      if (clearKeys.includes(rule.field)) return
      // The sync scaffolding (a tombstone included) is never sealed on any kind.
      if ((SEALED_PAYLOAD_META_KEYS as readonly string[]).includes(rule.field)) return

      const exemption = GATED_INDIRECTLY[`${rule.entity}.${rule.field}`]
      expect(
        exemption,
        `${rule.entity}.${rule.field} is a privileged field absent from ENTITY_CLEAR_KEYS, so a ` +
          `keyless workstation can never observe the act it records. Either add it to ` +
          `ENTITY_CLEAR_KEYS, or record here which visible field carries the same act and why it ` +
          `must stay sealed.`,
      ).toBeDefined()
      // The substitute gate must itself be visible, otherwise the exemption is a comment.
      expect(clearKeys).toContain(exemption.via)
      expect(
        PRIVILEGED_FIELD_RULES.some((r) => r.entity === rule.entity && r.field === exemption.via),
      ).toBe(true)
    },
  )

  /**
   * Through the REAL push-wire shape: the full patch beside `enc`, nothing stripped.
   * The pre-existing server test built its `WireChange` by hand and WITHOUT an `enc` envelope, so
   * it only ever proved that the gate filters what it is handed — a tautology that
   * stays green whatever the gate does.
   */
  it('refuses a forged co-signature on a full sealed patch', () => {
    expect(
      forbiddenFieldTransition('Nurse', {
        entityType: 'ClinicalReport',
        patch: {
          enc: { v: 1, iv: 'aaa', ct: 'bbb' },
          patientId: '00000000-0000-4000-8000-0000000000p1',
          coSignedBy: 'nurse-1',
        },
      } as never),
    ).toBe('report:cosign')
  })

  it('refuses a forged report signature on a full sealed patch', () => {
    expect(
      forbiddenFieldTransition('Radiographer', {
        entityType: 'ImagingOrder',
        patch: {
          enc: { v: 1, iv: 'aaa', ct: 'bbb' },
          patientId: '00000000-0000-4000-8000-0000000000p1',
          reportFindings: 'free text',
          reportSignature: { signatoryId: 'x', signatoryName: 'Dr Fictitious' },
        },
      } as never),
    ).toBe('imaging:report')
  })
})
