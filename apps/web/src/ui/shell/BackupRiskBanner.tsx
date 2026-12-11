import { AlertTriangle, ShieldAlert } from 'lucide-react'
import { Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { BackupRisk } from '@kenelafia/domain/backupRisk'

/**
 * States what is protected NOWHERE (neither server nor backup) — and stays SILENT otherwise.
 *
 * Presentation only: risk is computed elsewhere (`domain/backupRisk.ts`, pure;
 * `repo/backupStatus.ts` for reads). Silence is the default: a permanent banner would stop being
 * read and would no longer help on the day it truly matters. When it speaks, an export is owed, so
 * it carries the status tone; the icon and the sentence say how bad it is.
 */
export function BackupRiskBanner({ risk }: { risk: BackupRisk }) {
  if (risk.level === 'ok') return null
  const danger = risk.level === 'danger'
  const Icon = danger ? ShieldAlert : AlertTriangle
  return (
    <Alert
      tone={danger ? 'error' : 'warn'}
      role="status"
      icon={<Icon size={16} aria-hidden />}
      className="mb-3"
    >
      <p className="font-semibold">
        {danger
          ? S.backup.atRiskDanger(risk.atRiskCount, risk.atRiskDays)
          : S.backup.atRiskWarn(risk.atRiskCount, risk.atRiskDays)}
      </p>
      <p className="mt-1">{S.backup.atRiskHint}</p>
    </Alert>
  )
}
