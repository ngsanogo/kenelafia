import type { ApplyOutcome, EntityPayload, ReviewReason, SkipReason, WireChange } from './types.js'
import { isAppendOnlyEntityKind } from './types.js'

/** Compare two serialized HLCs — lexicographic order suffices (fixed widths on the client). */
export function hlcNewer(incoming: string, existing: string): boolean {
  return incoming > existing
}

/**
 * HLC node id (device UUID or `server`): letters, digits, `-`, `_` only — no `:` or `|`
 * (stamp / warehouse cursor separators).
 */
export const HLC_NODE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/**
 * Serialized HLC grammar `millis(15):counter(5):node` — shared by push, pull cursor and warehouse.
 * Width is load-bearing: {@link hlcNewer} compares lexicographically, so a mis-padded stamp sorts wrong.
 */
const WELL_FORMED_HLC = /^\d{15}:\d{5}:[A-Za-z0-9_-]{1,64}$/

/** Does `value` follow the serialized HLC grammar every side of the sync shares? */
export function isWellFormedHlc(value: unknown): value is string {
  return typeof value === 'string' && WELL_FORMED_HLC.test(value)
}

/**
 * Max future skew for a remote HLC (mirrors `core.HLC_MAX_FUTURE_SKEW_MS`). Duplicated here because
 * this module is a compiled leaf for the sync server and `core` is source-only.
 */
export const HLC_MAX_FUTURE_SKEW_MS = 2 * 24 * 60 * 60 * 1000

/**
 * May this node adopt a remote HLC (store it or advance a pull cursor)? Shared by server and
 * workstation. Refuse malformed stamps (a short millis sorts above every padded one and poisons
 * LWW/cursors) and implausibly future ones (a restarted RTC would win every race). Refuse, never
 * clamp: a clamped stamp would claim an instant it does not describe.
 */
export function isAdoptableWireHlc(hlc: string, nowMillis: number): boolean {
  if (!isWellFormedHlc(hlc)) return false
  // Safe after the regex: the first 15 characters are exactly the zero-padded millis.
  const millis = Number(hlc.slice(0, 15))
  return Number.isFinite(millis) && millis <= nowMillis + HLC_MAX_FUTURE_SKEW_MS
}

export interface StoredEntity {
  payload: EntityPayload
  updatedAtHlc: string
  version: number
}

export interface ApplyChangeInput {
  existing: StoredEntity | null
  change: WireChange
}

/** Applied carries `next`; skipped/review carry why. `duplicate` is decided by the batch ledger. */
export type ApplyChangeResult =
  | { outcome: 'applied'; next: StoredEntity; reason?: never }
  | { outcome: 'skipped'; reason: SkipReason; next?: never }
  | { outcome: 'review'; reason: ReviewReason; next?: never }

function patchHlc(patch: Record<string, unknown>): string | undefined {
  const h = patch.updatedAtHlc
  return typeof h === 'string' ? h : undefined
}

type FieldMetaMap = Record<string, { hlc: string; deviceId: string }>

/** Bookkeeping keys always taken from the incoming patch when a merge applies. */
const BOOKKEEPING_KEYS = new Set([
  'version',
  'updatedAt',
  'updatedAtHlc',
  'updatedBy',
  'updatedDevice',
  'deletedAt',
  'deletedBy',
  'deleteReason',
  'del',
])

/**
 * Identity and creation provenance — fixed at first write. Field-LWW would otherwise let a
 * client-chosen `fieldMeta` HLC rewrite medico-legal provenance or tenancy in the stored payload.
 */
const IMMUTABLE_ENTITY_KEYS = new Set([
  'id',
  'kind',
  'siteId',
  'createdAt',
  'createdBy',
  'createdDevice',
  'originDeviceId',
])

/**
 * Derived counters that must never win a field-LWW race. `quantityOnHand` is the
 * sum of `StockMovement.delta` on each workstation; replicating it would swallow concurrent
 * dispensations. Stripped from the wire too (`stripForbiddenSyncFields`); this skip is defence
 * in depth if a patch still carries it.
 */
const DERIVED_NEVER_MERGE_KEYS = new Set(['quantityOnHand'])

/** Void absorbs: once either replica is void, the merge stays void. */
function absorbInvoiceVoid(existing: EntityPayload, merged: EntityPayload): EntityPayload {
  const existingVoid = existing.status === 'void'
  const mergedVoid = merged.status === 'void'
  if (!existingVoid && !mergedVoid) return merged
  if (mergedVoid) return merged
  return {
    ...merged,
    status: 'void',
    voidedAt: existing.voidedAt ?? merged.voidedAt,
    voidReason: existing.voidReason ?? merged.voidReason,
  }
}

/** Nested journals inside a lifecycle entity — whole-field LWW would drop concurrent dispenses. */
function asObjectArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
}

function dispensedQty(line: Record<string, unknown> | undefined): number {
  const n = line?.dispensedQuantity
  return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

/**
 * Prescription lines are sealed once stored; only `dispensedQuantity` may rise in place.
 * Keep prescribed content from storage, never shrink the array, take max dispense per index.
 *
 * GROWTH is refused: an incoming array longer than storage used to append forged lines under LWW
 * (`prescription:write` + sync). Pharmacy also keys dispenses on positional index — append under a
 * hostile/buggy peer is a care integrity hole. First write (empty storage) still takes the incoming
 * lines; thereafter length is frozen to what the server already holds.
 */
function absorbPrescriptionLines(existing: unknown, incoming: unknown): unknown {
  const left = asObjectArray(existing)
  const right = asObjectArray(incoming)
  if (left.length === 0 && right.length === 0) {
    return existing === undefined && incoming === undefined ? undefined : []
  }
  // Empty storage → first materialisation of the lines (create / first update). Otherwise freeze
  // length to what is already held so a longer patch cannot smuggle an extra drug.
  if (left.length === 0) return right.map((row) => ({ ...row }))
  const out: Record<string, unknown>[] = []
  for (let i = 0; i < left.length; i++) {
    const stored = left[i]
    if (!stored) continue
    const patch = right[i]
    if (!patch) {
      out.push({ ...stored })
      continue
    }
    const qty = Math.max(dispensedQty(stored), dispensedQty(patch))
    const next: Record<string, unknown> = { ...stored }
    if (qty > 0) next.dispensedQuantity = qty
    else if (stored.dispensedQuantity !== undefined) next.dispensedQuantity = stored.dispensedQuantity
    else delete next.dispensedQuantity
    out.push(next)
  }
  return out
}

/**
 * Same rule as `deriveActivePrescriptionStatus` in `@kenelafia/domain/prescription` — kept here so
 * this compiled leaf stays free of a domain import (domain already depends on this package).
 * `completed` only when every line has a prescribed quantity and has reached it.
 */
function statusFromAbsorbedLines(lines: unknown): 'active' | 'completed' {
  const rows = asObjectArray(lines)
  if (rows.length === 0) return 'active'
  for (const line of rows) {
    const quantity = line.quantity
    if (typeof quantity !== 'number' || !(quantity > 0)) return 'active'
    if (dispensedQty(line) < quantity) return 'active'
  }
  return 'completed'
}

/**
 * After line absorb, `status` is derived again. Two pharmacists who each finish a different line
 * leave both replicas `active`; the lines merge to fully dispensed, but whole-field LWW on
 * `status` would keep `active` forever (pharmacy hides it via pending lines; the chart does not).
 * `cancelled` is explicit and absorbs, like invoice void — a concurrent dispense must not reopen it.
 */
function absorbPrescriptionLifecycle(existing: EntityPayload, merged: EntityPayload): EntityPayload {
  const lines =
    existing.lines === undefined && merged.lines === undefined
      ? undefined
      : absorbPrescriptionLines(existing.lines, merged.lines)
  const withLines = lines === undefined ? merged : { ...merged, lines }
  if (existing.status === 'cancelled' || withLines.status === 'cancelled') {
    return {
      ...withLines,
      status: 'cancelled',
      cancelledAt: existing.cancelledAt ?? withLines.cancelledAt,
      cancelReason: existing.cancelReason ?? withLines.cancelReason,
    }
  }
  return { ...withLines, status: statusFromAbsorbedLines(withLines.lines) }
}

/**
 * A birth's link to the baby's own record, `newbornPatientId`, is written once, by the workstation
 * that registers that baby, into the delivery's whole `births` array. Twins registered on two
 * workstations each send the array with their own baby's link only, and whole-field LWW kept one:
 * the other baby's chart could no longer be reached from the delivery, which offered to register
 * that baby again. So a link held by either side is kept on the birth of the same order that won.
 * The winner's own link stands, and a birth it left out is not brought back.
 */
function absorbNewbornLinks(births: unknown, ...others: unknown[]): unknown {
  if (!Array.isArray(births)) return births
  let changed = false
  const out = births.map((birth: unknown) => {
    if (!birth || typeof birth !== 'object') return birth
    const row = birth as Record<string, unknown>
    if (row.newbornPatientId != null || row.order == null) return birth
    for (const other of others) {
      const link = asObjectArray(other).find((b) => b.order === row.order)?.newbornPatientId
      if (typeof link === 'string' && link !== '') {
        changed = true
        return { ...row, newbornPatientId: link }
      }
    }
    return birth
  })
  return changed ? out : births
}

/** After field LWW, restore nested journals that must not silently lose history. */
function absorbNestedLedgers(
  entityType: string,
  existing: EntityPayload,
  merged: EntityPayload,
  patch: Record<string, unknown>,
): EntityPayload {
  if (entityType === 'Prescription') {
    return absorbPrescriptionLifecycle(existing, merged)
  }
  if (entityType === 'Delivery') {
    const births = absorbNewbornLinks(merged.births, existing.births, patch.births)
    return births === merged.births ? merged : { ...merged, births }
  }
  return merged
}

function finalizeMergedPayload(
  entityType: string,
  existing: EntityPayload,
  merged: EntityPayload,
  patch: Record<string, unknown>,
): EntityPayload {
  const withLedgers = absorbNestedLedgers(entityType, existing, merged, patch)
  return entityType === 'Invoice' ? absorbInvoiceVoid(existing, withLedgers) : withLedgers
}

/**
 * A change that lost every field can still carry a newborn's link that the stored delivery lacks
 * (`absorbNewbornLinks`): the registration written first and sent last. Only the link is taken.
 * The row's clock does not move, so the server stamps it above (`advanceWatermarkIfStalled`) and
 * every workstation fetches it again.
 */
function newbornLinksOfStaleChange(
  entityType: string,
  existing: StoredEntity,
  patch: Record<string, unknown>,
): ApplyChangeResult | null {
  if (entityType !== 'Delivery') return null
  const births = absorbNewbornLinks(existing.payload.births, patch.births)
  if (births === existing.payload.births) return null
  return {
    outcome: 'applied',
    next: {
      payload: { ...existing.payload, births },
      updatedAtHlc: existing.updatedAtHlc,
      version: existing.version,
    },
  }
}

/**
 * Invoice fields frozen at issuance. No later change — including a full-payload notes patch from
 * a peer that has not pulled a void, or a create replayed over the stored row — rewrites the deed.
 */
const INVOICE_FROZEN_AFTER_CREATE = new Set([
  'lines',
  'readableId',
  'patientId',
  'encounterId',
  'issuedAt',
  'currency',
  'coverageSnapshot',
  'sourceMovementIds',
])

function patchForFieldMerge(change: WireChange): Record<string, unknown> {
  if (change.entityType !== 'Invoice') return change.patch
  const patch = { ...change.patch }
  const fm = patch.fieldMeta
  const nextFm =
    fm && typeof fm === 'object' && !Array.isArray(fm) ? { ...(fm as Record<string, unknown>) } : null
  for (const key of INVOICE_FROZEN_AFTER_CREATE) {
    delete patch[key]
    if (nextFm) delete nextFm[key]
  }
  if (nextFm) patch.fieldMeta = nextFm
  return patch
}

function fieldMetaOf(payload: EntityPayload | Record<string, unknown>): FieldMetaMap {
  const fm = (payload as EntityPayload).fieldMeta
  return fm && typeof fm === 'object' ? { ...fm } : {}
}

/** Lexicographic max of two well-formed HLC strings. */
function maxHlc(a: string, b: string): string {
  return hlcNewer(a, b) ? a : b
}

/**
 * The clock a stored field is compared with, or `null` when the stored record has never written it.
 *
 * A field with a clock of its own uses it. A field the record carries without one predates field
 * clocks, or came from a write that did not stamp them: the record's clock is the most it can be
 * credited with. A field the record neither carries nor has a clock for was never written, so any
 * value is newer than its absence. Comparing it with the record's clock lost a field first set on
 * one workstation whenever another field had been edited elsewhere in between, and the push was
 * acknowledged all the same. A cleared field keeps its clock, so a clear is never undone this way.
 */
function storedFieldHlc(existing: EntityPayload, existingFm: FieldMetaMap, key: string): string | null {
  const own = existingFm[key]?.hlc
  if (own) return own
  return key in existing ? existing.updatedAtHlc : null
}

/**
 * Field-by-field LWW via `fieldMeta.hlc`. Returns `existing` unchanged (same reference) if nothing
 * wins. Entity bookkeeping is taken from the patch only when the entity HLC is newer — never
 * regress metadata on a fresh-field / stale-entity win.
 */
export function mergePayloadFieldAware(
  existing: EntityPayload,
  patch: Record<string, unknown>,
  changeHlc: string,
): EntityPayload {
  const existingFm = fieldMetaOf(existing)
  const patchFm = fieldMetaOf(patch)
  const incomingEntityHlc = patchHlc(patch) ?? changeHlc
  const entityNewer = hlcNewer(incomingEntityHlc, existing.updatedAtHlc)
  const merged: EntityPayload = { ...existing }
  const nextFm: FieldMetaMap = { ...existingFm }
  let anyFieldWon = false

  for (const [key, value] of Object.entries(patch)) {
    if (key === 'fieldMeta') continue
    if (BOOKKEEPING_KEYS.has(key)) continue
    if (IMMUTABLE_ENTITY_KEYS.has(key)) continue
    if (DERIVED_NEVER_MERGE_KEYS.has(key)) continue
    const incomingFieldHlc = patchFm[key]?.hlc ?? incomingEntityHlc
    const existingFieldHlc = storedFieldHlc(existing, existingFm, key)
    if (existingFieldHlc !== null && !hlcNewer(incomingFieldHlc, existingFieldHlc)) continue
    merged[key] = value
    if (patchFm[key]) nextFm[key] = patchFm[key]
    anyFieldWon = true
  }

  if (!anyFieldWon && !entityNewer) return existing

  if (entityNewer) {
    for (const key of BOOKKEEPING_KEYS) {
      if (key in patch) merged[key] = patch[key]
    }
  }

  // Stamp only beside a winning value. A blanket `patchFm` union would let a valueless
  // near-future `fieldMeta` HLC suppress honest edits of that field until the clock catches up.
  merged.fieldMeta = nextFm
  return merged
}

/**
 * Sealed-row merge: field LWW like {@link mergePayloadFieldAware}; `enc` is whole-record LWW on
 * the entity HLC (`fieldMeta.enc` ignored — a forged field clock must not smuggle a stale envelope).
 * Returns `null` when nothing wins. Watermark bumps on any field win so peers' pull cursors re-fetch.
 */
export function mergeSealedPayload(
  existing: EntityPayload,
  patch: Record<string, unknown>,
  changeHlc: string,
): { payload: EntityPayload; updatedAtHlc: string } | null {
  const existingFm = fieldMetaOf(existing)
  const patchFm = fieldMetaOf(patch)
  const incomingEntityHlc = patchHlc(patch) ?? changeHlc
  const entityNewer = hlcNewer(incomingEntityHlc, existing.updatedAtHlc)
  const merged: EntityPayload = { ...existing }
  const nextFm: FieldMetaMap = { ...existingFm }
  delete nextFm.enc
  let anyFieldWon = false
  let watermark = existing.updatedAtHlc

  for (const [key, value] of Object.entries(patch)) {
    if (key === 'fieldMeta' || key === 'enc') continue
    if (BOOKKEEPING_KEYS.has(key)) continue
    if (IMMUTABLE_ENTITY_KEYS.has(key)) continue
    if (DERIVED_NEVER_MERGE_KEYS.has(key)) continue
    const incomingFieldHlc = patchFm[key]?.hlc ?? incomingEntityHlc
    const existingFieldHlc = storedFieldHlc(existing, existingFm, key)
    if (existingFieldHlc !== null && !hlcNewer(incomingFieldHlc, existingFieldHlc)) continue
    merged[key] = value
    if (patchFm[key]) nextFm[key] = patchFm[key]
    anyFieldWon = true
    watermark = maxHlc(watermark, incomingFieldHlc)
  }

  if (entityNewer && 'enc' in patch) {
    merged.enc = patch.enc
  }

  if (!anyFieldWon && !entityNewer) return null

  if (entityNewer) {
    for (const key of BOOKKEEPING_KEYS) {
      if (key in patch) merged[key] = patch[key]
    }
    watermark = maxHlc(watermark, incomingEntityHlc)
  }

  // Same stamp-beside-value rule as mergePayloadFieldAware (`nextFm` already drops `enc`).
  merged.fieldMeta = nextFm
  return { payload: merged, updatedAtHlc: watermark }
}

/** True when either side already carries a sealed envelope — Option B merge applies. */
export function isSealedMergePayload(existing: EntityPayload, patch: Record<string, unknown>): boolean {
  return existing.enc != null || patch.enc != null
}

function entityFromCreatePatch(patch: Record<string, unknown>): EntityPayload {
  return patch as EntityPayload
}

/**
 * Applies an incoming change to a stored entity: field-wise LWW on the HLC. Idempotence (the same
 * `changeId` twice) is decided upstream, from the received ledger.
 */
export function applyChange({ existing, change }: ApplyChangeInput): ApplyChangeResult {
  const { op, patch, hlc } = change

  if (op === 'create') {
    const incoming = entityFromCreatePatch(patch)
    const incomingHlc = incoming.updatedAtHlc ?? hlc
    if (!existing) {
      return {
        outcome: 'applied',
        next: { payload: incoming, updatedAtHlc: incomingHlc, version: incoming.version },
      }
    }
    if (!hlcNewer(incomingHlc, existing.updatedAtHlc)) {
      return { outcome: 'skipped', reason: 'hlc_stale' }
    }
    // Id already stored: merge like an update (do not replace — protects append-only / provenance;
    // deterministic ids created offline on two desks must still converge).
    return mergeIntoExisting(existing, change)
  }

  if (op === 'update') {
    if (!existing) {
      return { outcome: 'review', reason: 'update_without_base' }
    }
    return mergeIntoExisting(existing, change)
  }

  if (op === 'delete') {
    if (!existing) return { outcome: 'skipped', reason: 'already_absent' }
    const incomingHlc = patchHlc(patch) ?? hlc
    if (!hlcNewer(incomingHlc, existing.updatedAtHlc)) {
      return { outcome: 'skipped', reason: 'hlc_stale' }
    }
    const merged = mergePayloadFieldAware(existing.payload, patch, hlc)
    return {
      outcome: 'applied',
      next: {
        payload: merged,
        updatedAtHlc: incomingHlc,
        version: typeof merged.version === 'number' ? merged.version : existing.version,
      },
    }
  }

  return { outcome: 'review', reason: `unknown_op:${String(op)}` }
}

/**
 * Merge into the row already stored under this id. Append-only kinds go to review (corrected by a
 * successor, never in place) — keyed on entity kind, not `category` (clinical lifecycle rows stay mutable).
 */
function mergeIntoExisting(existing: StoredEntity, change: WireChange): ApplyChangeResult {
  if (isAppendOnlyEntityKind(change.entityType)) {
    return { outcome: 'review', reason: 'clinical_inplace_update' }
  }
  const mergePatch = patchForFieldMerge(change)
  const incomingHlc = patchHlc(mergePatch) ?? change.hlc
  const stale = (): ApplyChangeResult =>
    newbornLinksOfStaleChange(change.entityType, existing, mergePatch) ?? {
      outcome: 'skipped',
      reason: 'hlc_stale',
    }

  const finish = (payload: EntityPayload, updatedAtHlc: string, version: number): ApplyChangeResult => {
    const nextPayload = finalizeMergedPayload(change.entityType, existing.payload, payload, mergePatch)
    return {
      outcome: 'applied',
      next: { payload: nextPayload, updatedAtHlc, version },
    }
  }

  if (isSealedMergePayload(existing.payload, mergePatch)) {
    const sealed = mergeSealedPayload(existing.payload, mergePatch, change.hlc)
    if (!sealed) return stale()
    return finish(
      sealed.payload,
      sealed.updatedAtHlc,
      typeof sealed.payload.version === 'number' ? sealed.payload.version : existing.version,
    )
  }

  const entityNewer = hlcNewer(incomingHlc, existing.updatedAtHlc)
  // No entity-HLC short-circuit: a fresher field must win even if the entity HLC is stale.
  const merged = mergePayloadFieldAware(existing.payload, mergePatch, change.hlc)
  if (merged === existing.payload) return stale()
  const nextHlc = entityNewer ? incomingHlc : existing.updatedAtHlc
  return finish(merged, nextHlc, typeof merged.version === 'number' ? merged.version : existing.version)
}

export function outcomeToAck(outcome: ApplyOutcome): boolean {
  return outcome === 'applied' || outcome === 'skipped' || outcome === 'duplicate'
}
