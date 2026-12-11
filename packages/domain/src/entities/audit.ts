import type { SyncMeta } from '../syncMeta'

/** Step 0 durability probe (replaced by real entities afterward). */
export interface DebugRecord extends SyncMeta {
  kind: 'DebugRecord'
  label: string
  payload: string
}

/** Traced access kind (access log §7.2). */
export type AccessAction =
  | 'view-record' // patient record opened (read)
  | 'search' // patient search
  | 'export' // data export/backup
  | 'print' // print (booklet, register…)
  | 'login'
  | 'login-failed'
  | 'break-glass' // emergency access: traced override of denied permission
  // Overriding a CLINICAL BARRIER (allergy), reason mandatory. Distinct from
  // `break-glass`, which bypasses a PERMISSION: here the rights are in order, it is the care itself
  // that carries the risk. Conflating them would make an incident report unreadable — one could no
  // longer tell whether someone forced an access or prescribed despite a declared allergy.
  | 'safety-override'
  | 'reidentify' // framed research pseudonym re-identification (§5.4) — justification required
  | 'policy-change' // RBAC exception change (UserPolicy) by administrator
  | 'merge' // non-destructive merge of two patient records (identity)

/**
 * ACCESS LOG entry (§7.2 requirement: exhaustive access traceability, including reads and
 * "break-glass"). Distinct from `changeLog`, which traces WRITES only. Append-only.
 *
 * Does NOT extend `SyncMeta` — but **is genuinely pushed to the server** by `sync/auditPush.ts`
 * (called from `sync/syncNow.ts`), through a dedicated path rather than entity replication.
 * `auditSeal.ts` leaves `userId` in the clear PRECISELY to make that push possible.
 *
 * Server-side, this `userId` is compared against the token identity and **labelled**
 * (`attested`/`unbound`/`mismatch`): the workstation declares it, the server states
 * whether it can vouch for it. Do not read this field back as an established identity without
 * looking at its label.
 */
export interface AccessLogEntry {
  seq?: number // local order cursor (Dexie auto-increment)
  id: string // UUID v4
  at: string // ISO — access timestamp
  siteId: string
  deviceId: string
  userId: string
  /** Cleartext label (legacy / migration). Omitted when `enc` carries sealed labels. */
  userName?: string
  role?: string
  action: AccessAction
  targetType?: string // e.g. 'Patient'
  targetId?: string
  targetLabel?: string
  /** Justification entered during break-glass. */
  reason?: string
  /** Sealed `userName` / `targetLabel` / `reason` at rest. */
  enc?: import('@kenelafia/core/keyvault').SealedBlob
  /** Emergency access (permission override), reviewed on the server's journal (ADR 0009). */
  emergency?: boolean
}
