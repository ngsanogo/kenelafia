import { useState } from 'react'
import { Download } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { sessionActor, sessionCan, sessionRights, type Session } from '@/auth/session'
import { exportPatientFhir, type FhirExportContext } from '@/repo/fhirExport'
import { exportPatientSummary } from '@/repo/patientSummaryExport'
import { downloadTextFile } from '@/ui/common/download'
import { nowIso } from '@/core/clock'
import { logFailure } from '@/telemetry/consoleSafe'
import type { Patient } from '@kenelafia/domain/entities'
import { useExportConfirm } from '@/ui/common/ExportConfirmDialog'
import { ExportReasonRequiredError } from '@/repo/exportReason'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'

/**
 * FHIR export (`data:export`): hide without permission; real control stays service-side. Opens the
 * shared export gate, where the person chooses between the whole record and the International Patient
 * Summary, then writes an offline `.fhir.json`.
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
    const gate = await confirmExport({
      sensitivity: 'identifying',
      title: S.exportGate.titleIdentifying,
      facts: [],
      options: [
        {
          id: 'record',
          label: S.exportGate.whatRecord,
          hint: S.exportGate.whatRecordHint,
          facts: [
            fmt(S.exportGate.factRecord, { id: patient.readableId }),
            ...(sessionCan(session, 'clinical:read:sensitive')
              ? []
              : [S.exportGate.factSensitiveWithheld]),
            ...(mayDiscloseDiagnosisCodes() ? [] : [S.exportGate.factDxWithheld]),
          ],
        },
        {
          id: 'summary',
          label: S.exportGate.whatSummary,
          hint: S.exportGate.whatSummaryHint,
          facts: [
            fmt(S.exportGate.factSummary, { id: patient.readableId }),
            S.exportGate.factSummarySensitive,
          ],
        },
      ],
      mode: 'identifying',
    })
    if (!gate.ok) return

    setBusy(true)
    setMsg(null)
    try {
      const ctx = {
        ...sessionRights(session),
        actor: sessionActor(session),
        reason: gate.reason,
      }
      setMsg(gate.option === 'summary' ? await exportSummary(ctx) : await exportRecord(ctx))
    } catch (e) {
      logFailure('patient.exportFhir', e)
      setMsg(
        e instanceof ExportReasonRequiredError ? S.exportGate.reasonRequired : S.patient.exportFhirError,
      )
    } finally {
      setBusy(false)
    }
  }

  function download(prefix: string, content: unknown) {
    downloadTextFile(
      JSON.stringify(content, null, 2),
      `${prefix}-${patient.readableId}-${nowIso().slice(0, 10)}.fhir.json`,
      'application/fhir+json',
    )
  }

  async function exportSummary(ctx: FhirExportContext): Promise<string> {
    const { document } = await exportPatientSummary(rt.db, rt.repos, patient.id, ctx)
    download('patient-summary', document)
    return S.patient.exportSummaryDone
  }

  async function exportRecord(ctx: FhirExportContext): Promise<string> {
    const result = await exportPatientFhir(rt.db, rt.repos, patient.id, ctx)
    download('patient-record', result.bundle)
    const parts = [S.patient.exportFhirDone.replace('{n}', String(result.observationCount))]
    if (result.reportCount > 0 || result.documentCount > 0) {
      parts.push(
        S.patient.exportFhirDocuments
          .replace('{r}', String(result.reportCount))
          .replace('{d}', String(result.documentCount)),
      )
    }
    if (result.diagnosisCodesWithheld > 0) parts.push(S.patient.exportFhirDxWithheld)
    return parts.join(' ')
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
