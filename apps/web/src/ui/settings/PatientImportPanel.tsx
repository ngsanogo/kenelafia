import { useRef, useState } from 'react'
import { AlertTriangle, CircleCheck, Upload } from 'lucide-react'
import { Alert, Button, Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import {
  parsePatientImportCsv,
  PATIENT_IMPORT_MAX_ROWS,
  type PatientImportFileError,
  type PatientImportParse,
  type PatientImportRowError,
} from '@kenelafia/domain/patientImport'
import { importPatients, type PatientImportOutcome } from '@/repo/patientImport'
import { userFacingError } from '@/ui/common/errorMessage'

const ERROR_PREVIEW_LIMIT = 10

function fileErrorMessage(error: PatientImportFileError): string {
  switch (error.code) {
    case 'empty':
      return S.patientImport.fileEmpty
    case 'missing-columns':
      return S.patientImport.fileMissingColumns((error.missing ?? []).join(', '))
    case 'too-many-rows':
      return S.patientImport.fileTooManyRows(PATIENT_IMPORT_MAX_ROWS)
  }
}

function rowErrorMessage(error: PatientImportRowError): string {
  switch (error.code) {
    case 'missing-family':
      return S.patientImport.errMissingFamily(error.line)
    case 'missing-given':
      return S.patientImport.errMissingGiven(error.line)
    case 'bad-gender':
      return S.patientImport.errBadGender(error.line, error.detail ?? '')
    case 'bad-birth-date':
      return S.patientImport.errBadBirthDate(error.line, error.detail ?? '')
    case 'field-too-long':
      return S.patientImport.errFieldTooLong(error.line)
  }
}

/**
 * Patient CSV import: parse, preview with per-line errors, then explicit import. Identity fields
 * only; each record uses the same repository path as the registration form.
 */
export function PatientImportPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const fileInput = useRef<HTMLInputElement | null>(null)
  const [parse, setParse] = useState<PatientImportParse | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const [outcome, setOutcome] = useState<PatientImportOutcome | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  async function onFileChosen(file: File) {
    setOutcome(null)
    setImportError(null)
    const result = parsePatientImportCsv(await file.text())
    if (!result.ok) {
      setParse(null)
      setFileError(fileErrorMessage(result))
      return
    }
    setFileError(null)
    setParse(result)
  }

  async function runImport() {
    if (parse === null || parse.rows.length === 0) return
    setBusy(true)
    setImportError(null)
    try {
      const result = await importPatients(
        { repos: rt.repos, index: rt.patientIndex },
        parse.rows,
        session.ctx,
        (done, total) => setProgress([done, total]),
      )
      setOutcome(result)
      setParse(null)
    } catch (error) {
      setImportError(userFacingError(error))
    } finally {
      setBusy(false)
      setProgress(null)
    }
  }

  return (
    <Card title={S.patientImport.title} description={S.patientImport.hint}>
      <p className="text-sm text-muted">{S.patientImport.expectedColumns}</p>

      <div className="mt-4">
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file !== undefined) void onFileChosen(file)
            e.target.value = ''
          }}
        />
        <Button isDisabled={busy} onPress={() => fileInput.current?.click()}>
          <Upload size={16} aria-hidden />
          {S.patientImport.choose}
        </Button>
      </div>

      {fileError !== null ? (
        <Alert tone="error" role="alert" className="mt-4" icon={<AlertTriangle size={16} aria-hidden />}>
          {fileError}
        </Alert>
      ) : null}

      {parse !== null ? (
        <div className="mt-4 flex flex-col gap-3 text-sm">
          <p className="font-medium text-ink">{S.patientImport.readyCount(parse.rows.length)}</p>
          {parse.ignoredColumns.length > 0 ? (
            <p className="text-muted">
              {S.patientImport.ignoredColumns(parse.ignoredColumns.join(', '))}
            </p>
          ) : null}
          {parse.errors.length > 0 ? (
            <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
              <p>{S.patientImport.errorCount(parse.errors.length)}</p>
              <ul className="mt-1 list-inside list-disc">
                {parse.errors.slice(0, ERROR_PREVIEW_LIMIT).map((error) => (
                  <li key={`${error.line}-${error.code}`}>{rowErrorMessage(error)}</li>
                ))}
              </ul>
              {parse.errors.length > ERROR_PREVIEW_LIMIT ? (
                <p className="mt-1">
                  {S.patientImport.moreErrors(parse.errors.length - ERROR_PREVIEW_LIMIT)}
                </p>
              ) : null}
            </Alert>
          ) : null}
          {parse.rows.length > 0 ? (
            <div>
              <Button onPress={() => void runImport()} isDisabled={busy}>
                {progress !== null
                  ? S.patientImport.importing(progress[0], progress[1])
                  : S.patientImport.importButton(parse.rows.length)}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {importError !== null ? (
        <Alert tone="error" role="alert" className="mt-4" icon={<AlertTriangle size={16} aria-hidden />}>
          {importError}
        </Alert>
      ) : null}

      {outcome !== null ? (
        <Alert tone="success" className="mt-4" icon={<CircleCheck size={16} aria-hidden />}>
          <p>{S.patientImport.doneCreated(outcome.created)}</p>
          {outcome.skippedExactDuplicates.length > 0 ? (
            <>
              <p className="mt-1">
                {S.patientImport.doneSkipped(outcome.skippedExactDuplicates.length)}
              </p>
              <ul className="mt-1 list-inside list-disc">
                {outcome.skippedExactDuplicates.slice(0, ERROR_PREVIEW_LIMIT).map((skip) => (
                  <li key={skip.line}>
                    {S.patientImport.doneSkippedItem(skip.line, skip.existingReadableId)}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          {outcome.possibleDuplicateLines.length > 0 ? (
            <p className="mt-1">{S.patientImport.donePossible(outcome.possibleDuplicateLines.length)}</p>
          ) : null}
          {outcome.failedLines.length > 0 ? (
            <p className="mt-1">{S.patientImport.doneFailed(outcome.failedLines.length)}</p>
          ) : null}
        </Alert>
      ) : null}
    </Card>
  )
}
