import type { FieldMeta } from '@kenelafia/domain/syncMeta'

/** Per-field LWW metadata stamped on every write (HLC + originating device). */
export function buildFieldMeta(
  fields: string[],
  hlc: string,
  deviceId: string,
): Record<string, FieldMeta> {
  const meta: Record<string, FieldMeta> = {}
  for (const f of fields) meta[f] = { hlc, deviceId }
  return meta
}
