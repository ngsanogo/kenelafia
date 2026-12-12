import type { EntityKind } from '@kenelafia/api-contract'
import { S } from '@/i18n'

/**
 * What a kind of record is called on screen. Every kind that syncs has a name: leaving one out does
 * not compile. The server's journal also names objects that are no record (a backup, a session), and a
 * newer server may name one this workstation does not know: that one is shown as it came.
 */
export function recordKindLabel(kind: string): string {
  const labels: Record<EntityKind, string> & Partial<Record<string, string>> = S.recordKinds
  return Object.hasOwn(labels, kind) ? (labels[kind] ?? kind) : kind
}
