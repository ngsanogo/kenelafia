import type { evaluateAlerts } from '@/clinical/alerts'
import type { AlertLevel } from '@/clinical/types'
import { resolveAlertMessage, resolveAlertSource } from '@/clinical/alertCopy'
import { S } from '@/i18n'
import { StatusNote, type NoteLevel } from './StatusNote'

const NOTE_LEVEL: Record<AlertLevel, NoteLevel> = {
  critical: 'alert',
  warning: 'warn',
  info: 'info',
}

/** Clinical threshold alerts — one status note, a line (icon, sentence, source) per alert. */
export function ClinicalAlertBanner({ alerts }: { alerts: ReturnType<typeof evaluateAlerts> }) {
  return (
    <StatusNote
      label={S.encounter.alertsLabel}
      lines={alerts.map((a, i) => ({
        key: `${a.conceptCode}-${i}`,
        level: NOTE_LEVEL[a.level],
        text: resolveAlertMessage(a),
        detail: resolveAlertSource(a),
      }))}
    />
  )
}
