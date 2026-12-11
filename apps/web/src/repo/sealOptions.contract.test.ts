/**
 * These two read-permission tables must never diverge by accident.
 *
 * `packages/api-contract/src/rbac.ts` decides what the server replicates to a role; this file
 * guards local Dexie reads and is the one `readGuardMiddleware` consumes. A PHI entity must carry
 * the same permission on both sides, except for a deliberate hardening listed below: the contract
 * may be `null` (non-PHI, no replication restriction) where the browser still requires a
 * permission — that direction is safe.
 */
import { describe, expect, it } from 'vitest'
import { ENTITY_READ_PERMISSION as CONTRACT } from '@kenelafia/api-contract'
import { ENTITY_READ_PERMISSION as LOCAL } from './sealOptions'

/**
 * Entities the browser guards more strictly than the server. Each line is a decision, not an
 * observation: the contract leaves them at `null` (non-PHI on the replication side), the device
 * requires a right to read them.
 */
const DELIBERATE_LOCAL_HARDENING: Record<string, string> = {
  FormDefinition: 'modèle de formulaire : non-PHI à répliquer, mais réservé au personnel clinique',
  StockItem: 'stock non répliqué (compteur) ; lecture locale réservée à la pharmacie',
  StockMovement: 'idem StockItem',
  User: 'comptes : jamais lisibles hors administration des utilisateurs',
  UserPolicy: 'idem User',
  DebugRecord: 'sonde de diagnostic : réservée à l’administration technique',
  VisitMotive: 'public offer of the facility; read on a workstation by the staff of the agenda',
  PractitionerAgenda: 'idem VisitMotive',
}

describe('read permissions: browser vs contract', () => {
  it('covers exactly the same entities', () => {
    expect(Object.keys(LOCAL).sort()).toEqual(Object.keys(CONTRACT).sort())
  })

  it('diverges only by an explicitly listed local hardening', () => {
    const unexplained: string[] = []
    for (const [kind, localPermission] of Object.entries(LOCAL)) {
      const contractPermission = CONTRACT[kind as keyof typeof CONTRACT]
      if (contractPermission === localPermission) continue
      // Authorized hardening: the contract imposes nothing, the device imposes something.
      if (contractPermission === null && kind in DELIBERATE_LOCAL_HARDENING) continue
      unexplained.push(`${kind}: contrat=${String(contractPermission)} / local=${localPermission}`)
    }
    // If this list is not empty, the two tables have drifted — decide, do not just turn this green.
    expect(unexplained).toEqual([])
  })

  it('is NEVER more permissive than the contract', () => {
    // The dangerous direction: reading locally what the server would refuse. A local `null` facing
    // a permission in the contract would be exactly that.
    const tooPermissive = Object.entries(LOCAL).filter(([kind, localPermission]) => {
      const contractPermission = CONTRACT[kind as keyof typeof CONTRACT]
      return contractPermission != null && localPermission !== contractPermission
    })
    expect(tooPermissive).toEqual([])
  })

  it('front-desk roles can read what they are meant to record', () => {
    // Writing a record without being able to read it back locally makes no sense.
    expect(LOCAL.Appointment).toBe('patient:read')
    expect(CONTRACT.Appointment).toBe('patient:read')
    expect(LOCAL.Consent).toBe('patient:read')
    expect(CONTRACT.Consent).toBe('patient:read')
  })
})
