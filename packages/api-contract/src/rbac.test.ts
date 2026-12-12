import { describe, expect, it } from 'vitest'
import {
  disambiguateUsername,
  assertBreakGlassEligible,
  assertPermission,
  canReadEntity,
  canWriteEntity,
  canWithOverrides,
  effectivePermissionsFor,
  GRANTABLE_PERMISSIONS,
  canGrant,
  ENTITY_READ_PERMISSION,
  ENTITY_WRITE_PERMISSION,
  entityReadPermission,
  ForbiddenError,
  forbiddenFieldTransition,
  hasPermission,
  isBreakGlassEligible,
  isRole,
  CONSULTATION_ROLES,
  PRACTICE_SERVICE_ROLES,
  PRIVILEGED_FIELD_RULES,
  ROLE_PERMISSIONS,
  can,
  SYNCABLE_ENTITY_KINDS,
} from './index.js'
import type { EntityKind, Permission, Role } from './index.js'

describe('RBAC shared model', () => {
  it('keeps the role → permission table intact after the move to the contract', () => {
    expect(can('Physician', 'clinical:read')).toBe(true)
    expect(can('Physician', 'clinical:write')).toBe(true)
    expect(can('DataEngineer', 'clinical:read')).toBe(false)
    expect(can('ItAdmin', 'research:read')).toBe(true)
    expect(can('Cashier', 'clinical:read')).toBe(false)
    expect(can('Cashier', 'billing:manage')).toBe(true)
    expect(can('Cashier', 'billing:reverse')).toBe(false)
    expect(can('ItAdmin', 'billing:reverse')).toBe(true)
    expect(can('MedicalSecretary', 'billing:reverse')).toBe(false)
    expect(can('Physician', 'billing:reverse')).toBe(false)
    expect(can('MedicalSecretary', 'patient:read')).toBe(true)
    expect(can('MedicalSecretary', 'clinical:read')).toBe(false)
  })
})

describe('entity → permission map (server-side sync authorization)', () => {
  it('declares a read and write permission for every entity kind', () => {
    // The Record<EntityKind, …> type already forces exhaustiveness at compile time; this pins it at
    // runtime so a future kind cannot slip in with `undefined` (which would read as "allow").
    for (const kind of Object.keys(ENTITY_READ_PERMISSION)) {
      expect(ENTITY_READ_PERMISSION).toHaveProperty(kind)
      expect(ENTITY_WRITE_PERMISSION).toHaveProperty(kind)
    }
  })

  it('gates identifying clinical data behind clinical:read', () => {
    expect(entityReadPermission('Encounter')).toBe('clinical:read')
    expect(entityReadPermission('Observation')).toBe('clinical:read')
    expect(entityReadPermission('Prescription')).toBe('clinical:read')
    expect(entityReadPermission('AllergyIntolerance')).toBe('clinical:read')
  })

  it('gates patient identity behind patient:read', () => {
    expect(entityReadPermission('Patient')).toBe('patient:read')
    expect(entityReadPermission('Appointment')).toBe('patient:read')
  })

  it('leaves non-PHI, function-critical kinds ungated (User, UserPolicy, FormDefinition)', () => {
    expect(entityReadPermission('User')).toBeNull()
    expect(entityReadPermission('UserPolicy')).toBeNull()
    expect(entityReadPermission('FormDefinition')).toBeNull()
  })

  it('nullReadPermIsNonPhi: a SYNCABLE kind may read with a null permission ONLY if it is proven non-PHI', () => {
    // A null read permission means `canReadEntity(null, kind)` is true — a device enrolled with the
    // site secret but no user session (role=null) can pull it. That is safe ONLY for genuinely non-PHI
    // kinds. The pull route also refuses NON-syncable kinds outright, so the danger is exactly the
    // intersection {syncable} ∩ {null read perm}. This allow-list is the enforced version of that
    // reasoning: a future kind that lands syncable with a null read permission (or an existing kind
    // like StockMovement being made syncable while still null) fails the build here instead of leaking.
    const PROVEN_NON_PHI: ReadonlySet<EntityKind> = new Set<EntityKind>([
      'User', // profile (name, role) — required for login/display; password hash stays local
      'UserPolicy', // RBAC config — needed to compute effective permissions
      'FormDefinition', // blank form template — no patient data
      'VisitMotive', // a facility's public offer: label, duration, who may book
      'PractitionerAgenda', // a clinician's weekly hours and booking settings, published anyway
    ])
    const syncableNullRead = SYNCABLE_ENTITY_KINDS.filter((k) => ENTITY_READ_PERMISSION[k] === null)
    for (const kind of syncableNullRead) {
      expect(
        PROVEN_NON_PHI.has(kind),
        `${kind} is syncable + null read perm — must be proven non-PHI`,
      ).toBe(true)
    }
  })
})

describe('field-level authorization — separation of duties on privileged transitions', () => {
  const imagingOrder = (patch: Record<string, unknown>) => ({
    entityType: 'ImagingOrder' as const,
    patch,
  })
  const clinicalReport = (patch: Record<string, unknown>) => ({
    entityType: 'ClinicalReport' as const,
    patch,
  })

  it('every privileged field names a real permission and a syncable entity', () => {
    for (const rule of PRIVILEGED_FIELD_RULES) {
      expect(SYNCABLE_ENTITY_KINDS).toContain(rule.entity)
      // The permission must be one a role can actually hold (some role grants it), else the rule would
      // forbid the act to EVERYONE, which is a silent denial-of-service, not authorization.
      const someRoleHasIt = Object.values(ROLE_PERMISSIONS).some((perms) =>
        perms.includes(rule.permission),
      )
      expect(someRoleHasIt, rule.permission).toBe(true)
    }
  })

  it('an imaging:write role may NOT sign a report (needs imaging:report)', () => {
    expect(
      forbiddenFieldTransition(
        'Nurse',
        imagingOrder({ status: 'reported', reportSignature: { signatoryId: 'u1' } }),
      ),
    ).toBe('imaging:report')
    expect(forbiddenFieldTransition('Midwife', imagingOrder({ reportConclusion: 'normal' }))).toBe(
      'imaging:report',
    )
  })

  it('acquiring / cancelling imaging stays a plain imaging:write act', () => {
    expect(forbiddenFieldTransition('Nurse', imagingOrder({ status: 'acquired' }))).toBeNull()
    expect(forbiddenFieldTransition('Nurse', imagingOrder({ status: 'cancelled' }))).toBeNull()
  })

  it('a report:write author may NOT co-sign a report — needs report:cosign (#audit)', () => {
    // Writing a report is report:write (every MEDICAL_STAFF role); co-signing it is the SENIOR
    // separation-of-duties act report:cosign. Before this rule the co-signature was sealed and
    // server-unpoliced, so a nurse could forge a senior co-signature inside `enc`.
    expect(forbiddenFieldTransition('Nurse', clinicalReport({ coSignedBy: 'u1' }))).toBe('report:cosign')
    expect(forbiddenFieldTransition('Midwife', clinicalReport({ coSignedBy: 'u1' }))).toBe(
      'report:cosign',
    )
    // A Physician holds report:cosign → the co-sign act is allowed.
    expect(forbiddenFieldTransition('Physician', clinicalReport({ coSignedBy: 'u1' }))).toBeNull()
  })

  it('an account role change needs user:manage; repeating the held role does not', () => {
    const user = (patch: Record<string, unknown>) => ({ entityType: 'User' as const, patch })
    // A nurse promoting herself: the held role is Nurse, the patch says ItAdmin.
    expect(forbiddenFieldTransition('Nurse', user({ role: 'ItAdmin' }), { role: 'Nurse' })).toBe(
      'user:manage',
    )
    // A workstation recording the account it signed in with repeats the held role.
    expect(forbiddenFieldTransition('Nurse', user({ role: 'Nurse' }), { role: 'Nurse' })).toBeNull()
    // Nothing held (a fresh account): any role named is a grant, so it fires — fail-closed.
    expect(forbiddenFieldTransition('Nurse', user({ role: 'Nurse' }), null)).toBe('user:manage')
    expect(forbiddenFieldTransition('Nurse', user({ role: 'Nurse' }))).toBe('user:manage')
    expect(forbiddenFieldTransition('Nurse', user({ role: 'Nurse' }), {})).toBe('user:manage')
    // A person's own profile edit that does not touch the role is no account act at all.
    expect(
      forbiddenFieldTransition(
        'Nurse',
        { entityType: 'User', entityId: 'n1', patch: { name: 'Awa' } },
        { role: 'Nurse' },
        'n1',
      ),
    ).toBeNull()
    // The administrator may grant any job.
    expect(forbiddenFieldTransition('ItAdmin', user({ role: 'Physician' }), null)).toBeNull()
  })

  it('deactivating or reactivating an account needs user:manage; repeating its state does not', () => {
    const user = (patch: Record<string, unknown>) => ({ entityType: 'User' as const, patch })
    const active = { role: 'Physician', deletedAt: null, del: 0 }
    const closed = { role: 'Physician', deletedAt: new Date('2026-07-22T09:10:00Z'), del: 1 }
    // A colleague closes the account, or brings back the one an administrator closed.
    expect(
      forbiddenFieldTransition(
        'MedicalSecretary',
        user({ deletedAt: '2026-07-22T09:10:00Z', del: 1 }),
        active,
      ),
    ).toBe('user:manage')
    expect(forbiddenFieldTransition('MedicalSecretary', user({ deletedAt: null, del: 0 }), closed)).toBe(
      'user:manage',
    )
    // `del` cannot move without `deletedAt`, nor the other way round.
    expect(forbiddenFieldTransition('MedicalSecretary', user({ del: 0 }), closed)).toBe('user:manage')
    expect(forbiddenFieldTransition('MedicalSecretary', user({ deletedAt: null }), closed)).toBe(
      'user:manage',
    )
    // The same state under another timestamp is no change: the account row keeps its own time.
    expect(
      forbiddenFieldTransition(
        'MedicalSecretary',
        user({ deletedAt: '2026-07-23T08:00:00Z', del: 1 }),
        closed,
      ),
    ).toBeNull()
    // An active account written as active (a workstation recording its sign-in, its name repeated).
    expect(
      forbiddenFieldTransition('MedicalSecretary', user({ name: 'Awa', deletedAt: null, del: 0 }), {
        ...active,
        name: 'Awa',
      }),
    ).toBeNull()
    // Nothing held: a tombstone is a change — fail-closed.
    expect(forbiddenFieldTransition('Nurse', user({ deletedAt: null, del: 0 }), null)).toBe(
      'user:manage',
    )
    // The administrator may do either.
    expect(forbiddenFieldTransition('ItAdmin', user({ deletedAt: null, del: 0 }), closed)).toBeNull()
    expect(
      forbiddenFieldTransition('ItAdmin', user({ deletedAt: '2026-07-22T09:10:00Z', del: 1 }), active),
    ).toBeNull()
  })

  it("an account's last day is set, moved or cleared by user:manage only", () => {
    const user = (patch: Record<string, unknown>) => ({ entityType: 'User' as const, patch })
    const held = { role: 'Nurse', deletedAt: null, del: 0, accessEndsOn: '2026-12-31' }
    // The intern pushes their own date further, or clears it.
    expect(forbiddenFieldTransition('Nurse', user({ accessEndsOn: '2027-06-30' }), held)).toBe(
      'user:manage',
    )
    expect(forbiddenFieldTransition('Nurse', user({ accessEndsOn: null }), held)).toBe('user:manage')
    // Repeating the held date, or "no end" in either spelling, is no change.
    expect(forbiddenFieldTransition('Nurse', user({ accessEndsOn: '2026-12-31' }), held)).toBeNull()
    expect(
      forbiddenFieldTransition('Nurse', user({ accessEndsOn: null }), {
        ...held,
        accessEndsOn: undefined,
      }),
    ).toBeNull()
    // The administrator sets it.
    expect(forbiddenFieldTransition('ItAdmin', user({ accessEndsOn: '2027-06-30' }), held)).toBeNull()
  })

  it('a professional number is written by user:manage only, its own holder included', () => {
    const user = (professionalNumber: string | null) => ({
      entityType: 'User' as const,
      entityId: 'doc',
      patch: { professionalNumber },
    })
    const held = { role: 'Physician', professionalNumber: 'M-1234' }
    expect(forbiddenFieldTransition('Physician', user('M-9999'), held, 'doc')).toBe('user:manage')
    expect(forbiddenFieldTransition('Physician', user(null), held, 'doc')).toBe('user:manage')
    // A whole record sent again repeats it; absent and null both say there is none.
    expect(forbiddenFieldTransition('Physician', user('M-1234'), held, 'doc')).toBeNull()
    expect(
      forbiddenFieldTransition(
        'Physician',
        user(null),
        { ...held, professionalNumber: undefined },
        'doc',
      ),
    ).toBeNull()
    expect(forbiddenFieldTransition('ItAdmin', user('M-9999'), held, 'admin')).toBeNull()
  })

  it("an account's name is changed by its holder or by user:manage, nobody else", () => {
    const rename = (entityId: string, name: string) => ({
      entityType: 'User' as const,
      entityId,
      patch: { name },
    })
    const held = { role: 'Physician', name: 'Dr Diallo' }
    // A colleague at the desk renames the physician: the name signs the physician's next documents.
    expect(forbiddenFieldTransition('MedicalSecretary', rename('doc', 'Dr Faux'), held, 'desk')).toBe(
      'user:manage',
    )
    // The physician renames their own account.
    expect(forbiddenFieldTransition('Physician', rename('doc', 'Dr A. Diallo'), held, 'doc')).toBeNull()
    // Repeating the held name (a whole record re-sent) is no rename.
    expect(
      forbiddenFieldTransition('MedicalSecretary', rename('doc', 'Dr Diallo'), held, 'desk'),
    ).toBeNull()
    // An administrator renames anyone.
    expect(forbiddenFieldTransition('ItAdmin', rename('doc', 'Dr Faux'), held, 'admin')).toBeNull()
    // No actor known: never taken for the holder.
    expect(forbiddenFieldTransition('Physician', rename('doc', 'Dr Faux'), held)).toBe('user:manage')
  })

  it("a login is moved by its holder or user:manage; anyone's workstation writes the twin rename", () => {
    const id = '8f3c2b10-0000-4000-8000-000000000001'
    const login = (username: string) => ({
      entityType: 'User' as const,
      entityId: id,
      patch: { username },
    })
    const held = { role: 'Physician', username: 'drdiallo' }
    expect(forbiddenFieldTransition('MedicalSecretary', login('autre'), held, 'desk')).toBe(
      'user:manage',
    )
    // Two records claiming one login after a sync: the rename `reconcileUsernames` writes.
    const twin = disambiguateUsername('drdiallo', id)
    expect(twin).not.toBe('drdiallo')
    expect(forbiddenFieldTransition('MedicalSecretary', login(twin), held, 'desk')).toBeNull()
    // The same suffix on another login is no twin rename of this one.
    expect(
      forbiddenFieldTransition(
        'MedicalSecretary',
        login(disambiguateUsername('autre', id)),
        held,
        'desk',
      ),
    ).toBe('user:manage')
    expect(forbiddenFieldTransition('Physician', login('a.diallo'), held, id)).toBeNull()
    expect(forbiddenFieldTransition('ItAdmin', login('autre'), held, 'admin')).toBeNull()
    // Nothing held: no twin to recognise, the rule fires.
    expect(forbiddenFieldTransition('MedicalSecretary', login(twin), null, 'desk')).toBe('user:manage')
  })

  it('a held value only relaxes a whenChanged rule — never a presence rule', () => {
    // `coSignedBy` fires on presence: passing the same stored value must not let it through.
    expect(
      forbiddenFieldTransition('Nurse', clinicalReport({ coSignedBy: 'u1' }), { coSignedBy: 'u1' }),
    ).toBe('report:cosign')
  })

  it('a cashier may NOT forge a payment reversal — needs billing:reverse (CAI-06)', () => {
    const payment = (patch: Record<string, unknown>) => ({
      entityType: 'Payment' as const,
      patch,
    })
    // Collecting is billing:manage; writing direction:reversal is the administrator act.
    expect(forbiddenFieldTransition('Cashier', payment({ direction: 'reversal' }))).toBe(
      'billing:reverse',
    )
    expect(forbiddenFieldTransition('MedicalSecretary', payment({ direction: 'reversal' }))).toBe(
      'billing:reverse',
    )
    expect(forbiddenFieldTransition('Physician', payment({ direction: 'reversal' }))).toBe(
      'billing:reverse',
    )
    // Ordinary collection stays a plain billing:manage act.
    expect(forbiddenFieldTransition('Cashier', payment({ direction: 'in', amountXof: 2000 }))).toBeNull()
    expect(forbiddenFieldTransition('ItAdmin', payment({ direction: 'reversal' }))).toBeNull()
    // Withdrawn from this administrator: the field is closed to them too.
    expect(
      forbiddenFieldTransition('ItAdmin', payment({ direction: 'reversal' }), null, null, {
        revoke: ['billing:reverse'],
      }),
    ).toBe('billing:reverse')
  })

  it('the senior roles pass every privileged transition', () => {
    for (const role of ['Physician', 'ItAdmin'] as const) {
      expect(forbiddenFieldTransition(role, clinicalReport({ coSignedBy: 'u1' }))).toBeNull()
      expect(
        forbiddenFieldTransition(role, imagingOrder({ status: 'reported', reportSignature: {} })),
      ).toBeNull()
    }
  })

  it('fail-closed: a null or unknown role is refused every privileged transition', () => {
    expect(forbiddenFieldTransition(null, clinicalReport({ coSignedBy: 'u1' }))).toBe('report:cosign')
    expect(forbiddenFieldTransition('Martian', imagingOrder({ reportSignature: {} }))).toBe(
      'imaging:report',
    )
  })

  it('a patch that touches no privileged field is never gated', () => {
    expect(forbiddenFieldTransition('Nurse', clinicalReport({ status: 'final' }))).toBeNull()
    expect(forbiddenFieldTransition('Nurse', imagingOrder({ notes: 'call the patient' }))).toBeNull()
  })
})

describe('the mark of a sensitive visit', () => {
  const visit = (patch: Record<string, unknown>) => ({ entityType: 'Encounter' as const, patch })
  const withdrawn = { grant: [], revoke: ['clinical:read:sensitive' as const] }
  const by = (patch: Record<string, unknown>, held: Record<string, unknown> | null) =>
    forbiddenFieldTransition('Nurse', visit(patch), held, 'nurse', withdrawn)

  it('is put by anyone who writes the visit, and lifted by someone who may open it', () => {
    expect(by({ sensitive: true }, { sensitive: false })).toBeNull()
    expect(by({ sensitive: false }, { sensitive: true })).toBe('clinical:read:sensitive')
    expect(by({ sensitive: null }, { sensitive: true })).toBe('clinical:read:sensitive')
    expect(
      forbiddenFieldTransition('Nurse', visit({ sensitive: false }), { sensitive: true }),
    ).toBeNull()
  })

  it('asks nothing of a visit that carries no mark, nor of another field', () => {
    expect(by({ sensitive: false }, { sensitive: undefined })).toBeNull()
    expect(by({ status: 'finished' }, { sensitive: true })).toBeNull()
  })

  it('is kept when the held value is not known', () => {
    expect(by({ sensitive: false }, null)).toBe('clinical:read:sensitive')
  })
})

describe('canReadEntity — closes the critical hole (low-privilege role pulling PHI)', () => {
  it('lets clinical staff read the clinical record', () => {
    expect(canReadEntity('Physician', 'Patient')).toBe(true)
    expect(canReadEntity('Physician', 'Encounter')).toBe(true)
    expect(canReadEntity('Midwife', 'Observation')).toBe(true)
  })

  it('refuses the warehouse identity any identifying patient or clinical data over sync', () => {
    expect(canReadEntity('DataEngineer', 'Patient')).toBe(false)
    expect(canReadEntity('DataEngineer', 'Encounter')).toBe(false)
    expect(canReadEntity('DataEngineer', 'Observation')).toBe(false)
    expect(canReadEntity('DataEngineer', 'Prescription')).toBe(false)
  })

  it('refuses a cashier the clinical record but allows patient demographics and invoices', () => {
    expect(canReadEntity('Cashier', 'Encounter')).toBe(false)
    expect(canReadEntity('Cashier', 'Patient')).toBe(true)
    expect(canReadEntity('Cashier', 'Invoice')).toBe(true)
    expect(canReadEntity('Cashier', 'Payment')).toBe(true)
    expect(canReadEntity('Cashier', 'StockItem')).toBe(false)
    expect(canReadEntity('Cashier', 'StockMovement')).toBe(false)
  })

  it('lets the clinical staff pull the stock journal, not the front desk', () => {
    expect(canReadEntity('Nurse', 'StockItem')).toBe(true)
    expect(canReadEntity('Nurse', 'StockMovement')).toBe(true)
    expect(canReadEntity('MedicalSecretary', 'StockItem')).toBe(false)
    expect(canReadEntity('MedicalSecretary', 'StockMovement')).toBe(false)
  })

  it('fail-closed for a role-less enrolled device: no PHI, only function-critical kinds', () => {
    expect(canReadEntity(null, 'Patient')).toBe(false)
    expect(canReadEntity(null, 'Encounter')).toBe(false)
    expect(canReadEntity(null, 'User')).toBe(true)
    expect(canReadEntity(null, 'FormDefinition')).toBe(true)
    expect(canReadEntity(null, 'StockItem')).toBe(false)
    expect(canReadEntity(null, 'StockMovement')).toBe(false)
    expect(canReadEntity(null, 'Invoice')).toBe(false)
    expect(canReadEntity(null, 'Payment')).toBe(false)
  })

  it('lets every currently-synced clinical role read what its screens already show', () => {
    // A regression guard: the roles that hold clinical:read must keep reading every clinical kind,
    // or enforcing the map would silently break their offline cache.
    const clinicalRoles = ['ItAdmin', 'Physician', 'Nurse', 'Midwife'] as const
    const clinicalKinds = SYNCABLE_ENTITY_KINDS.filter(
      (k) => ENTITY_READ_PERMISSION[k] === 'clinical:read',
    )
    for (const role of clinicalRoles) {
      for (const kind of clinicalKinds) {
        expect(canReadEntity(role, kind)).toBe(true)
      }
    }
  })
})

describe('the entity gates with a person’s exceptions', () => {
  const without = (...revoke: Permission[]) => ({ grant: [], revoke })

  it('reads without what was withdrawn', () => {
    // Physician holds both patient:read and clinical:read — Patient stays readable via the
    // clinical stub until clinical:read itself is withdrawn.
    expect(canReadEntity('Physician', 'Patient', without('patient:read'))).toBe(true)
    expect(canReadEntity('Physician', 'Patient', without('patient:read', 'clinical:read'))).toBe(false)
    expect(canReadEntity('Physician', 'Encounter', without('clinical:read'))).toBe(false)
    // Cashier has patient:read only — that single withdrawal closes Patient.
    expect(canReadEntity('Cashier', 'Patient', without('patient:read'))).toBe(false)
  })

  it('writes without what was withdrawn', () => {
    expect(canWriteEntity('Physician', 'Prescription', without())).toBe(true)
    expect(canWriteEntity('Physician', 'Prescription', without('prescription:write'))).toBe(false)
  })

  it('writes what the till needs once the till was granted, and nothing else', () => {
    const till = { grant: ['billing:manage' as const], revoke: [] }
    for (const kind of ['Invoice', 'Payment', 'CashClosing'] as const) {
      expect(canWriteEntity('Nurse', kind)).toBe(false)
      expect(canWriteEntity('Nurse', kind, till)).toBe(true)
    }
    expect(canWriteEntity('Nurse', 'Tariff', till)).toBe(false)
    expect(canWriteEntity(null, 'Invoice', till)).toBe(false)
    expect(canWriteEntity('Martian', 'Invoice', till)).toBe(false)
  })
})

describe('canWriteEntity', () => {
  it('requires the matching write permission', () => {
    expect(canWriteEntity('Physician', 'Prescription')).toBe(true)
    expect(canWriteEntity('DataEngineer', 'Prescription')).toBe(false)
    expect(canWriteEntity('Nurse', 'StockMovement')).toBe(true)
    expect(canWriteEntity('Cashier', 'StockMovement')).toBe(false)
  })

  it('leaves User writes ungated here (governed by bootstrap + the /users route)', () => {
    expect(canWriteEntity(null, 'User')).toBe(true)
  })
})

describe('what an exception may grant', () => {
  const everyPermission = [...new Set(Object.values(ROLE_PERMISSIONS).flat())]
  const roles = Object.keys(ROLE_PERMISSIONS) as Role[]

  it('grants four rights, each to someone who holds the right it builds on', () => {
    const offered = Object.fromEntries(
      roles.map((role) => [role, everyPermission.filter((p) => canGrant(role, p)).sort()]),
    )
    // Written by hand: what a facility may hand out without changing a job is a decision.
    expect(offered).toEqual({
      ItAdmin: [],
      Physician: ['data:export', 'patient:merge', 'research:read'],
      Nurse: ['billing:manage', 'data:export', 'patient:merge', 'research:read'],
      Midwife: ['billing:manage', 'data:export', 'patient:merge', 'research:read'],
      MedicalSecretary: [],
      Cashier: [],
      DataEngineer: [],
      TechnicalSupport: [],
    })
  })

  it('ignores every other grant, administration and the research family included', () => {
    for (const role of roles) {
      const granted = effectivePermissionsFor(role, { grant: everyPermission, revoke: [] })
      const added = granted.filter((p) => !can(role, p))
      expect(added.filter((p) => !GRANTABLE_PERMISSIONS.has(p))).toEqual([])
    }
    expect(canWithOverrides('Physician', { grant: ['user:manage'] }, 'user:manage')).toBe(false)
    expect(canWithOverrides('Nurse', { grant: ['admin:access'] }, 'admin:access')).toBe(false)
    expect(canWithOverrides('Physician', { grant: ['research:export'] }, 'research:export')).toBe(false)
    expect(
      canWithOverrides('Physician', { grant: ['research:reidentify'] }, 'research:reidentify'),
    ).toBe(false)
  })

  it('never grants a right a privileged field asks for', () => {
    for (const rule of PRIVILEGED_FIELD_RULES) {
      expect(GRANTABLE_PERMISSIONS.has(rule.permission), rule.permission).toBe(false)
    }
  })

  it('stops with the right it builds on, which another grant cannot bring back', () => {
    const till = { grant: ['billing:manage' as const], revoke: ['billing:read' as const] }
    expect(canWithOverrides('Nurse', till, 'billing:manage')).toBe(false)
    expect(
      canWithOverrides(
        'Cashier',
        { grant: ['clinical:write', 'patient:merge'], revoke: [] },
        'patient:merge',
      ),
    ).toBe(false)
  })

  it('lets the ROLE confer research permissions, and revoke still reduces access', () => {
    expect(can('ItAdmin', 'research:reidentify')).toBe(true)
    expect(canWithOverrides('ItAdmin', { revoke: ['research:reidentify'] }, 'research:reidentify')).toBe(
      false,
    )
  })
})

/**
 * FAIL-CLOSED AT THE SERVER BOUNDARY.
 *
 * `role` on the server is a free database column typed `string | null`, not a session type. Two
 * values must never grant anything: `null` (a workstation enrolled by shared secret with nobody
 * signed in) and a role the table does not know (a typo, or a role removed from the code while
 * rows still carry it).
 */
describe('server-side guards refuse what they cannot recognise', () => {
  it('hasPermission refuses a role-less device and an unknown role, without throwing', () => {
    // Not throwing matters as much as refusing: an exception here would 500 the sync endpoint
    // instead of cleanly denying, and a crash loop reads like an outage, not a refusal.
    expect(hasPermission(null, 'clinical:read')).toBe(false)
    expect(hasPermission('MedecinChef', 'clinical:read')).toBe(false) // not in the table
    expect(hasPermission('', 'clinical:read')).toBe(false)
    expect(hasPermission('Physician', 'clinical:read')).toBe(true) // …and it still says yes
  })

  it('canReadEntity and canWriteEntity refuse a role-less device on every gated kind', () => {
    expect(canReadEntity(null, 'Observation')).toBe(false)
    expect(canWriteEntity(null, 'Observation')).toBe(false)
    expect(canReadEntity(null, 'Patient')).toBe(false)
    expect(canWriteEntity(null, 'Patient')).toBe(false)
    // Ungated, function-critical kinds stay readable — otherwise a fresh workstation cannot boot.
    expect(canReadEntity(null, 'FormDefinition')).toBe(true)
    expect(canReadEntity(null, 'User')).toBe(true)
    expect(canReadEntity(null, 'UserPolicy')).toBe(true)
  })

  /**
   * Read and write are NOT symmetric here, deliberately, and nothing tested it before: reading a
   * form template is harmless and every clinical role needs it to render a screen, but AUTHORING
   * one changes what every clinician in the facility sees — so it costs `clinical:write`. A test
   * that assumed symmetry (mine did) would have argued for opening the write side.
   */
  it('reading a form template is free; authoring one is not', () => {
    expect(entityReadPermission('FormDefinition')).toBeNull()
    expect(canWriteEntity(null, 'FormDefinition')).toBe(false)
    expect(canWriteEntity('Cashier', 'FormDefinition')).toBe(false)
    expect(canWriteEntity('Physician', 'FormDefinition')).toBe(true)
    // Same shape for the RBAC config itself: readable by the workstation, writable by an admin.
    expect(canWriteEntity(null, 'UserPolicy')).toBe(false)
    expect(canWriteEntity('Physician', 'UserPolicy')).toBe(false)
  })

  it('an unknown role reads nothing clinical, rather than defaulting to permissive', () => {
    expect(canReadEntity('MedecinChef', 'Observation')).toBe(false)
    expect(canWriteEntity('MedecinChef', 'Observation')).toBe(false)
  })

  it('isRole recognises exactly the roles the table declares — no more, no less', () => {
    // Derived from the table on purpose: a second hand-written list would drift, and a drifting
    // list on a security boundary drifts in the permissive direction.
    for (const role of Object.keys(ROLE_PERMISSIONS)) expect(isRole(role)).toBe(true)
    expect(isRole('MedecinChef')).toBe(false)
    expect(isRole('')).toBe(false)
    expect(isRole(null)).toBe(false)
    expect(isRole(undefined)).toBe(false)
    expect(isRole(42)).toBe(false)
    // Object.hasOwn, not `in`: an inherited key must not be mistaken for a role.
    expect(isRole('toString')).toBe(false)
    expect(isRole('constructor')).toBe(false)
  })
})

/**
 * Per-user overrides. The audit found the ONLY test of this precedence was a tautology
 * (`f(x) === f(x)`), so inverting grant/revoke shipped green. These pin it against literals.
 */
describe('override precedence — revoke always wins over grant', () => {
  it('revoking a permission the role holds takes it away', () => {
    expect(can('Physician', 'billing:manage')).toBe(true)
    expect(canWithOverrides('Physician', { revoke: ['billing:manage'] }, 'billing:manage')).toBe(false)
  })

  it('granting and revoking the SAME permission denies it', () => {
    // The dangerous direction: if grant won, a user could keep an access an admin just removed.
    expect(
      canWithOverrides(
        'Nurse',
        { grant: ['billing:manage'], revoke: ['billing:manage'] },
        'billing:manage',
      ),
    ).toBe(false)
  })

  it('a grant confers a permission the role does not have', () => {
    expect(can('Nurse', 'billing:manage')).toBe(false)
    expect(canWithOverrides('Nurse', { grant: ['billing:manage'] }, 'billing:manage')).toBe(true)
  })

  it('no override at all behaves exactly like the bare role', () => {
    for (const overrides of [undefined, null, {}, { grant: [] }, { revoke: [] }] as const) {
      expect(canWithOverrides('Physician', overrides, 'clinical:read')).toBe(true)
      expect(canWithOverrides('Physician', overrides, 'user:manage')).toBe(false)
    }
  })

  it('assertPermission throws for the role AND for a revoked permission', () => {
    expect(() => assertPermission('Physician', 'clinical:read')).not.toThrow()
    expect(() => assertPermission('Cashier', 'clinical:read')).toThrow(ForbiddenError)
    expect(() =>
      assertPermission('Physician', 'billing:manage', { revoke: ['billing:manage'] }),
    ).toThrow(ForbiddenError)
    // The error must name what was refused — it is what the user-facing message is built from.
    //
    // Captured as a VALUE rather than asserted inside a `catch`: assertions in a conditional branch
    // are simply skipped when the branch is not taken, so a version that stopped refusing would
    // leave nothing to fail here (`vitest/no-conditional-expect`). On an access-control test that
    // is the whole oracle — the suite would go green precisely when the guard stopped guarding.
    const err: unknown = (() => {
      try {
        assertPermission('Cashier', 'clinical:read')
        return new Error('assertPermission resolved instead of refusing')
      } catch (e: unknown) {
        return e
      }
    })()
    expect(err).toBeInstanceOf(ForbiddenError)
    expect((err as ForbiddenError).permission).toBe('clinical:read')
    expect((err as ForbiddenError).role).toBe('Cashier')
    expect((err as ForbiddenError).code).toBe('FORBIDDEN')
  })
})

/**
 * Break-glass: a role may perform an action it lacks, IN AN EMERGENCY, traced and flagged. The
 * list existed for a long time with no caller at all — it documented a rule nobody applied.
 */
describe('break-glass — only the eligible permissions may ever be overridden', () => {
  it('admin permissions are HARD refusals no emergency can unlock', () => {
    expect(() => assertBreakGlassEligible('settings:write', 'Cashier')).toThrow(ForbiddenError)
    expect(() => assertBreakGlassEligible('user:manage', 'Cashier')).toThrow(ForbiddenError)
    expect(isBreakGlassEligible('settings:write')).toBe(false)
    expect(isBreakGlassEligible('user:manage')).toBe(false)
  })

  it('the documented emergency actions pass', () => {
    for (const p of [
      'patient:merge',
      'data:export',
      'research:export',
      'clinical:read',
      'clinical:read:sensitive',
    ] as const) {
      expect(isBreakGlassEligible(p)).toBe(true)
      expect(() => assertBreakGlassEligible(p, 'Cashier')).not.toThrow()
    }
  })

  it('sensitive-visit READ is break-glass eligible for roles that lack it', () => {
    expect(can('TechnicalSupport', 'clinical:read:sensitive')).toBe(false)
    expect(() => assertBreakGlassEligible('clinical:read:sensitive', 'TechnicalSupport')).not.toThrow()
  })

  // The night-guard scenario. A role WITHOUT `clinical:read` (the secretary, the cashier)
  // faces a chart it must open in an emergency. The decision is that this
  // READ is a traced break-glass, not a hard refusal — anything else denies emergency care.
  it('emergency clinical READ is eligible for a role that lacks clinical:read', () => {
    for (const role of ['MedicalSecretary', 'Cashier'] as const) {
      expect(can(role, 'clinical:read')).toBe(false)
      expect(() => assertBreakGlassEligible('clinical:read', role)).not.toThrow()
    }
    expect(isBreakGlassEligible('clinical:read')).toBe(true)
  })

  // Emergency access is to SEE, never to silently WRITE under a role that cannot. Altering
  // the record requires a traced role change, so `clinical:write` stays a hard refusal even in
  // emergency — the deliberate asymmetry that keeps break-glass a read override, not a write bypass.
  it('emergency clinical WRITE stays a hard refusal', () => {
    expect(isBreakGlassEligible('clinical:write')).toBe(false)
    expect(() => assertBreakGlassEligible('clinical:write', 'Cashier')).toThrow(ForbiddenError)
  })
})

/**
 * The role table itself. Spot-checked against the DUTIES each role has on the ground, not against
 * the table — a test that re-reads the table would agree with any table.
 */
describe('the role table says what each job may do', () => {
  it('among the clinicians, only the doctor cosigns', () => {
    expect(can('Physician', 'report:cosign')).toBe(true)
    expect(can('Nurse', 'report:cosign')).toBe(false)
    expect(can('Midwife', 'report:cosign')).toBe(false)
  })

  it('the administrator can do everything the doctor does — a solo owner works from one account', () => {
    // A practice starts with one account, the administrator, who also sees the patients.
    for (const p of ROLE_PERMISSIONS.Physician) expect(can('ItAdmin', p), p).toBe(true)
    expect(can('Physician', 'settings:write')).toBe(false)
    expect(can('Physician', 'user:manage')).toBe(false)
    expect(can('Physician', 'data:export')).toBe(false)
  })

  it('the till, the front desk and the warehouse identity never reach the clinical record', () => {
    for (const role of ['Cashier', 'MedicalSecretary', 'DataEngineer'] as const) {
      expect(can(role, 'clinical:read'), role).toBe(false)
      expect(can(role, 'clinical:read:sensitive'), role).toBe(false)
    }
    expect(can('DataEngineer', 'patient:read')).toBe(false)
  })

  it('technical support reads the clinical stub but never the identity or a sensitive visit', () => {
    expect(can('TechnicalSupport', 'clinical:read')).toBe(true)
    expect(can('TechnicalSupport', 'patient:read')).toBe(false)
    expect(can('TechnicalSupport', 'patient:write')).toBe(false)
    expect(can('TechnicalSupport', 'clinical:read:sensitive')).toBe(false)
  })

  it('a medical secretary runs the front desk and the till, never accounts or settings', () => {
    expect(can('MedicalSecretary', 'appointment:write')).toBe(true)
    expect(can('MedicalSecretary', 'billing:manage')).toBe(true)
    expect(can('MedicalSecretary', 'admin:users')).toBe(false)
    expect(can('MedicalSecretary', 'admin:access')).toBe(false)
    expect(can('MedicalSecretary', 'clinical:write')).toBe(false)
    expect(can('MedicalSecretary', 'settings:write')).toBe(false)
  })
})

/**
 * THE WHOLE MATRIX, pinned as literals.
 *
 * The spot checks above cover the denials that matter most, but they left ~60 mutants alive in the
 * table itself: a permission could be added to or removed from a role and the suite stayed green.
 * On the product's security boundary, silent drift is the one thing that must not be possible.
 *
 * Be honest about what this is: a CHANGE DETECTOR, not a proof that the rights are correct. Only
 * the product owner can say a Nurse should co-sign a report. What it guarantees is that nobody can
 * change who may do what without editing this file too — the decision becomes visible in review
 * instead of hiding in a spread operator three definitions deep.
 *
 * The shared groups are pinned once, because that is how the table is built: the clinical roles
 * are compositions of the same base lists. Literal groups cover the same ground as one list per
 * role, and stay readable.
 */
describe('the permission matrix cannot drift unnoticed', () => {
  const CLINICAL_BASE = [
    'patient:read',
    'patient:write',
    'clinical:read',
    'clinical:read:sensitive',
    'clinical:write',
    'appointment:write',
  ]
  const MEDICAL_STAFF = [
    ...CLINICAL_BASE,
    'imaging:write',
    'pharmacy:write',
    'prescription:write',
    'billing:read',
    'report:write',
    'certificate:write',
  ]
  const CASHIER = ['patient:read', 'billing:read', 'billing:manage']

  const EXPECTED: Record<string, readonly string[]> = {
    ItAdmin: [
      ...MEDICAL_STAFF,
      'billing:manage',
      'billing:tariffs',
      'billing:reverse',
      'report:cosign',
      'imaging:report',
      'patient:merge',
      'patient:delete',
      'settings:write',
      'agenda:configure',
      'verification:deposit',
      'user:manage',
      'admin:users',
      'admin:access',
      'admin:sync',
      'data:export',
      'fhir:read',
      'access-log:read',
      'research:read',
      'research:export',
      'research:reidentify',
      'data:import',
    ],
    Physician: [
      ...MEDICAL_STAFF,
      'billing:manage',
      'billing:tariffs',
      'report:cosign',
      'imaging:report',
      'verification:deposit',
      'agenda:configure',
    ],
    Nurse: MEDICAL_STAFF,
    Midwife: [...MEDICAL_STAFF, 'verification:deposit', 'agenda:configure'],
    MedicalSecretary: [
      'patient:read',
      'patient:write',
      'appointment:write',
      'agenda:configure',
      'billing:read',
      'billing:manage',
    ],
    Cashier: CASHIER,
    // ETL identity for the warehouse feed (narrowed): the extraction API and
    // NOTHING else — deliberately not `data:export`, which also opens the workstation backup export,
    // and not `fhir:read`, which hands out whole charts outside the feed's journal.
    DataEngineer: ['warehouse:read'],
    TechnicalSupport: ['clinical:read', 'admin:sync', 'access-log:read'],
  }

  it('grants each role exactly the permissions declared here, and no others', () => {
    // Compared as sorted sets: declaration ORDER is not part of the contract, membership is.
    for (const [role, expected] of Object.entries(EXPECTED)) {
      expect([...ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS]].sort(), role).toEqual(
        [...new Set(expected)].sort(),
      )
    }
  })

  it('covers every role in the table — a new role cannot arrive unpinned', () => {
    // Without this, adding a role would silently escape the assertion above.
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual(Object.keys(EXPECTED).sort())
  })

  it('keeps the roles that must never reach the clinical record at their exact size', () => {
    // The narrowest roles are the ones a widening bug would hurt most, and the ones most likely to
    // be widened "just a little" by a future convenience change.
    expect(ROLE_PERMISSIONS.Cashier).toEqual(['patient:read', 'billing:read', 'billing:manage'])
    expect(ROLE_PERMISSIONS.TechnicalSupport).toEqual(['clinical:read', 'admin:sync', 'access-log:read'])
    // A leaked ETL credential must open nothing but the extraction feed.
    expect(ROLE_PERMISSIONS.DataEngineer).toEqual(['warehouse:read'])
  })

  /**
   * The FHIR API is the server-side twin of the in-app export — any chart by id and the
   * whole facility in one `$export`, outside the per-kind filter of `canReadEntity`. It belongs to
   * exactly the roles that may export the record in-app, as a property, so widening one without
   * the other fails here.
   */
  it('gives the FHIR API to exactly the roles that hold data:export — never the ETL role', () => {
    const holders = (permission: string) =>
      Object.entries(ROLE_PERMISSIONS)
        .filter(([, perms]) => (perms as readonly string[]).includes(permission))
        .map(([role]) => role)
        .sort()
    expect(holders('fhir:read')).toEqual(holders('data:export'))
    expect(holders('fhir:read')).toEqual(['ItAdmin'])
    expect(ROLE_PERMISSIONS.Physician).not.toContain('fhir:read')
  })

  it('names who may deposit verification documents in the table, not in a route', () => {
    const holders = Object.entries(ROLE_PERMISSIONS)
      .filter(([, perms]) => perms.includes('verification:deposit'))
      .map(([role]) => role)
      .sort()
    // The same people named: the administrator (settings:write) and the clinical leads.
    expect(holders).toEqual(['ItAdmin', 'Midwife', 'Physician'])
  })

  it('never lets a per-user override grant the FHIR read API', () => {
    expect(effectivePermissionsFor('Physician', { grant: ['fhir:read'], revoke: [] })).not.toContain(
      'fhir:read',
    )
    expect(isBreakGlassEligible('fhir:read')).toBe(false)
  })

  /**
   * The two halves of the warehouse / export split, asserted as a property rather than restated as a list: the
   * bulk feed permission belongs to exactly one role, and it is not the in-app export permission.
   * Written this way so adding `warehouse:read` to a convenient role fails HERE, at the SSOT, and
   * not only in the sync-api integration suite a contributor may not run.
   */
  it('keeps the warehouse feed permission on the ETL role alone, distinct from data:export', () => {
    const holders = Object.entries(ROLE_PERMISSIONS)
      .filter(([, perms]) => perms.includes('warehouse:read'))
      .map(([role]) => role)
    expect(holders).toEqual(['DataEngineer'])
    // And the roles that legitimately export in-app must NOT gain the bulk feed with it.
    expect(ROLE_PERMISSIONS.ItAdmin).toContain('data:export')
    expect(ROLE_PERMISSIONS.ItAdmin).not.toContain('warehouse:read')
  })

  it('never lets a per-user override grant the warehouse feed', () => {
    // A policy exception is how a clinical account gets a little more reach; the identified bulk
    // feed is not "a little more reach". Reaching it must mean holding the role.
    expect(
      effectivePermissionsFor('Physician', { grant: ['warehouse:read'], revoke: [] }),
    ).not.toContain('warehouse:read')
    // Nor may it be opened in an emergency: a headless feed has no bedside.
    expect(isBreakGlassEligible('warehouse:read')).toBe(false)
  })

  it('never lets a per-user override grant payment reversal (CAI-06)', () => {
    // Role change is the path — a Cashier with a crafted grant must still lack billing:reverse.
    expect(effectivePermissionsFor('Cashier', { grant: ['billing:reverse'], revoke: [] })).not.toContain(
      'billing:reverse',
    )
    expect(
      effectivePermissionsFor('MedicalSecretary', { grant: ['billing:reverse'], revoke: [] }),
    ).not.toContain('billing:reverse')
    // Holding the role still works; revoke still reduces.
    expect(effectivePermissionsFor('ItAdmin', { grant: [], revoke: [] })).toContain('billing:reverse')
    expect(effectivePermissionsFor('ItAdmin', { grant: [], revoke: ['billing:reverse'] })).not.toContain(
      'billing:reverse',
    )
  })
})

/**
 * The access-control table for health data, ROW BY ROW: each entity kind's read/write permission
 * is asserted individually rather than derived from the source table, because a test that
 * recomputes the thing it checks asserts nothing, and `Record<EntityKind, …>` only forces a row to
 * exist, not to say the right thing — moving `Prescription` from `clinical:read` to `patient:read`
 * still compiles. When a row here has to change, that is a deliberate access-control decision.
 */
describe('§5 — the entity permission table, one assertion per row', () => {
  const EXPECTED_READ: Record<EntityKind, string | null> = {
    Patient: 'patient:read',
    Pregnancy: 'clinical:read',
    Encounter: 'clinical:read',
    Observation: 'clinical:read',
    Consent: 'patient:read',
    FormDefinition: null,
    FormResponse: 'clinical:read',
    Appointment: 'patient:read',
    ImagingOrder: 'clinical:read',
    Prescription: 'clinical:read',
    AllergyIntolerance: 'clinical:read',
    // Reading stock takes a WRITE permission on purpose: quantities are a pharmacy concern and the
    // read/write split does not exist for this family (see the table's own note).
    StockItem: 'pharmacy:write',
    StockMovement: 'pharmacy:write',
    User: null,
    UserPolicy: null,
    DebugRecord: null,
    Tariff: 'billing:read',
    Invoice: 'billing:read',
    Payment: 'billing:read',
    CashClosing: 'billing:read',
    ClinicalReport: 'clinical:read',
    MedicalCertificate: 'clinical:read',
    Attachment: 'clinical:read',
    Procedure: 'clinical:read',
    Immunization: 'clinical:read',
    MedicationStatement: 'clinical:read',
    Delivery: 'clinical:read',
    Condition: 'clinical:read',
    ProgramEnrollment: 'clinical:read',
    ProgramStateTransition: 'clinical:read',
    UncodedTerm: 'clinical:read',
    ContactAttempt: 'patient:read',
    PractitionerUnavailability: 'patient:read',
    VisitMotive: null,
    PractitionerAgenda: null,
    PrescriptionTemplate: 'clinical:read',
    WaitlistEntry: 'patient:read',
  }

  const EXPECTED_WRITE: Record<EntityKind, string | null> = {
    Patient: 'patient:write',
    Pregnancy: 'clinical:write',
    Encounter: 'clinical:write',
    Observation: 'clinical:write',
    Consent: 'patient:write',
    FormDefinition: 'clinical:write',
    FormResponse: 'clinical:write',
    Appointment: 'appointment:write',
    ImagingOrder: 'imaging:write',
    Prescription: 'prescription:write',
    AllergyIntolerance: 'clinical:write',
    StockItem: 'pharmacy:write',
    StockMovement: 'pharmacy:write',
    User: null,
    UserPolicy: 'user:manage',
    DebugRecord: null,
    // Setting prices is not the till's.
    Tariff: 'billing:tariffs',
    Invoice: 'billing:manage',
    Payment: 'billing:manage',
    CashClosing: 'billing:manage',
    ClinicalReport: 'report:write',
    MedicalCertificate: 'certificate:write',
    Attachment: 'clinical:write',
    Procedure: 'clinical:write',
    Immunization: 'clinical:write',
    MedicationStatement: 'clinical:write',
    Delivery: 'clinical:write',
    Condition: 'clinical:write',
    ProgramEnrollment: 'clinical:write',
    ProgramStateTransition: 'clinical:write',
    UncodedTerm: 'clinical:write',
    ContactAttempt: 'appointment:write',
    PractitionerUnavailability: 'appointment:write',
    VisitMotive: 'agenda:configure',
    PractitionerAgenda: 'agenda:configure',
    PrescriptionTemplate: 'prescription:write',
    WaitlistEntry: 'appointment:write',
  }

  it('gates reads exactly as declared, entity by entity', () => {
    for (const [kind, permission] of Object.entries(EXPECTED_READ)) {
      expect(ENTITY_READ_PERMISSION[kind as EntityKind], `read ${kind}`).toBe(permission)
      expect(entityReadPermission(kind as EntityKind), `entityReadPermission ${kind}`).toBe(permission)
    }
  })

  it('gates writes exactly as declared, entity by entity', () => {
    for (const [kind, permission] of Object.entries(EXPECTED_WRITE)) {
      expect(ENTITY_WRITE_PERMISSION[kind as EntityKind], `write ${kind}`).toBe(permission)
    }
  })

  it('covers exactly these entity kinds — a kind added or removed moves this test', () => {
    expect(Object.keys(ENTITY_READ_PERMISSION).sort()).toEqual(Object.keys(EXPECTED_READ).sort())
    expect(Object.keys(ENTITY_WRITE_PERMISSION).sort()).toEqual(Object.keys(EXPECTED_WRITE).sort())
  })

  it('never leaves a PHI-bearing kind ungated for reads', () => {
    // The inverse framing of the allow-list above: state the ungated kinds outright, so a new one
    // appearing is a failure here rather than a judgement call at review time.
    const ungated = Object.entries(EXPECTED_READ)
      .filter(([, p]) => p === null)
      .map(([k]) => k)
      .sort()
    expect(ungated).toEqual([
      'DebugRecord',
      'FormDefinition',
      'PractitionerAgenda',
      'User',
      'UserPolicy',
      'VisitMotive',
    ])
  })
})

describe('every role is one a practice assigns', () => {
  it('the table holds the consultation jobs and the service account, and nothing else', () => {
    // No role is kept only so that a stored row resolves: a role nobody may be given is a set of
    // rights nobody reviews.
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual(
      [...CONSULTATION_ROLES, ...PRACTICE_SERVICE_ROLES].sort(),
    )
    expect(new Set([...CONSULTATION_ROLES, ...PRACTICE_SERVICE_ROLES]).size).toBe(
      CONSULTATION_ROLES.length + PRACTICE_SERVICE_ROLES.length,
    )
  })

  /**
   * Every machine surface has a holder a new practice can create. Without it the
   * warehouse feed and its OMOP export (`warehouse:read`) had no assignable holder anywhere on a
   * practice, and the FHIR API (`fhir:read`) only its administrator.
   */
  it('a practice can assign a holder of every machine-surface permission', () => {
    const assignable = [...CONSULTATION_ROLES, ...PRACTICE_SERVICE_ROLES]
    for (const permission of ['warehouse:read', 'fhir:read'] as const) {
      expect(
        assignable.some((role) => ROLE_PERMISSIONS[role].includes(permission)),
        permission,
      ).toBe(true)
    }
    // The service account is that holder for the feed, and holds nothing a person at a desk uses.
    expect(PRACTICE_SERVICE_ROLES).toEqual(['DataEngineer'])
    expect(ROLE_PERMISSIONS.DataEngineer).toEqual(['warehouse:read'])
  })
})
