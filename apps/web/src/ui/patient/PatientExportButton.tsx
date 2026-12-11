import { useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { sessionActor, sessionCan, type Session } from '@/auth/session'
import { exportPatientFhir } from '@/repo/fhirExport'
import { downloadTextFile } from '@/ui/common/download'
import { nowIso } from '@/core/clock'
import { logFailure } from '@/telemetry/consoleSafe'
import type { Patient } from '@kenelafia/domain/entities'
import { useExportConfirm } from '@/ui/common/ExportConfirmDialog'
import { ExportReasonRequiredError } from '@/repo/exportReason'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'

/**
 * FHIR export (`data:export`): hide without permission; real control stays service-side. Opens the
 * shared export gate, then writes an offline `.fhir.json`.
 */
export function PatientExportButton({
  rt,
  session,
  patient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
}) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const confirmExport = useExportConfirm()

  if (!sessionCan(session, 'data:export')) return null

  async function doExport() {
    const facts = [S.exportGate.factRecord.replace('{id}', patient.readableId)]
    if (!mayDiscloseDiagnosisCodes()) facts.push(S.exportGate.factDxWithheld)

    const gate = await confirmExport({
      sensitivity: 'identifying',
      title: S.exportGate.titleIdentifying,
      facts,
      mode: 'identifying',
    })
    if (!gate.ok) return

    setBusy(true)
    setMsg(null)
    try {
      const result = await exportPatientFhir(rt.db, rt.repos, patient.id, {
        role: session.user.role,
        actor: sessionActor(session),
        reason: gate.reason,
      })
      downloadTextFile(
        JSON.stringify(result.bundle, null, 2),
        `patient-record-${patient.readableId}-${nowIso().slice(0, 10)}.fhir.json`,
        'application/fhir+json',
      )
      const parts = [S.patient.exportFhirDone.replace('{n}', String(result.observationCount))]
      if (result.reportCount > 0 || result.documentCount > 0) {
        parts.push(
          S.patient.exportFhirDocuments
            .replace('{r}', String(result.reportCount))
            .replace('{d}', String(result.documentCount)),
        )
      }
      if (result.diagnosisCodesWithheld > 0) parts.push(S.patient.exportFhirDxWithheld)
      setMsg(parts.join(' '))
    } catch (e) {
      logFailure('patient.exportFhir', e)
      setMsg(
        e instanceof ExportReasonRequiredError ? S.exportGate.reasonRequired : S.patient.exportFhirError,
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="quiet" onPress={() => void doExport()} isDisabled={busy}>
        <Download size={16} aria-hidden /> {busy ? S.patient.exportingFhir : S.patient.exportFhir}
      </Button>
      {msg ? (
        <span role="status" className="max-w-64 text-right text-sm text-muted">
          {msg}
        </span>
      ) : null}
    </div>
  )
}
