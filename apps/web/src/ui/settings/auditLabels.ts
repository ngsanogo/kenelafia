import { S } from '@/i18n'

/** What a journal entry records, in words. A code without a label is shown as it is. */
export function accessActionLabel(entry: { action: string; targetType?: string | null }): string {
  const labels = S.settings.auditActions as Record<string, string>
  const label = labels[entry.action] ?? entry.action
  const kinds = S.settings.auditPrintKinds as Record<string, string>
  const printed = entry.action === 'print' && entry.targetType ? kinds[entry.targetType] : undefined
  return printed ? `${label} (${printed})` : label
}
