import { useState } from 'react'
import { AlertTriangle, CircleCheck } from 'lucide-react'
import {
  Alert,
  Button,
  Card,
  FileButton,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import {
  parsePatientImportCsv,
  PATIENT_IMPORT_MAX_ROWS,
  type PatientImportFileError,
  type PatientImportParse,
  type PatientImportRow,
  type PatientImportRowError,
} from '@kenelafia/domain/patientImport'
import { importPatients, type PatientImportOutcome } from '@/repo/patientImport'
import { decodeSpreadsheetText } from '@kenelafia/domain/textFile'
import { birthDateLabel, genderLabel } from '@/ui/patient/patientLabels'
import { userFacingError } from '@/ui/common/errorMessage'

const ERROR_PREVIEW_LIMIT = 10
const PREVIEW_ROWS = 5
const OPEN_LIST_LINES = 10

function fileErrorMessage(error: PatientImportFileError): string {
  switch (error.code) {
    case 'empty':
      return S.patientImport.fileEmpty
    case 'missing-columns':
      return S.patientImport.fileMissingColumns(
        (error.missing ?? []).map((column) => S.patientImport.columns[column]).join(', '),
      )
    case 'too-many-rows':
      return S.patientImport.fileTooManyRows(PATIENT_IMPORT_MAX_ROWS)
    case 'month-first-dates':
      return S.patientImport.fileMonthFirst(error.example?.line ?? 0, error.example?.value ?? '')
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
    case 'bad-phone':
      return S.patientImport.errBadPhone(error.line, error.detail ?? '')
    case 'field-too-long':
      return S.patientImport.errFieldTooLong(error.line)
  }
}

/**
 * Patient CSV import: parse, preview with per-line errors, then explicit import. Identity fields
 * only; each record uses the same repository path as the registration form.
 */
export function PatientImportPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const [parse, setParse] = useState<PatientImportParse | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<[number, number] | null>(null)
  const [outcome, setOutcome] = useState<PatientImportOutcome | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  async function onFileChosen(file: File) {
    setOutcome(null)
    setImportError(null)
    const result = parsePatientImportCsv(decodeSpreadsheetText(new Uint8Array(await file.arrayBuffer())))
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
        <FileButton
          accept={['.csv', 'text/csv', 'text/plain']}
          isDisabled={busy}
          onPick={(file) => void onFileChosen(file)}
        >
          {S.patientImport.choose}
        </FileButton>
      </div>

      {fileError !== null ? (
        <Alert tone="error" role="alert" className="mt-4" icon={<AlertTriangle size={16} aria-hidden />}>
          {fileError}
        </Alert>
      ) : null}

      {parse !== null ? (
        <div className="mt-4 flex flex-col gap-3 text-sm">
          <p className="font-medium text-ink">{S.patientImport.readyCount(parse.rows.length)}</p>
          {parse.rows.length > 0 ? <ImportPreview rows={parse.rows} /> : null}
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
          <LineList
            title={S.patientImport.doneSkipped(outcome.skippedExactDuplicates.length)}
            lines={outcome.skippedExactDuplicates.map((l) =>
              S.patientImport.doneSkippedItem(l.line, l.readableId),
            )}
          />
          <LineList
            title={S.patientImport.donePossible(outcome.possibleDuplicates.length)}
            lines={outcome.possibleDuplicates.map((l) =>
              S.patientImport.donePossibleItem(l.line, l.readableId),
            )}
          />
          <LineList
            title={S.patientImport.doneFailed(outcome.failedLines.length)}
            lines={outcome.failedLines.map((line) => S.patientImport.doneFailedItem(line))}
          />
        </Alert>
      ) : null}
    </Card>
  )
}

/**
 * Every line, however many: each one is a person to look at, and the report is shown only once. A long
 * list starts folded, so that the next one stays in view.
 */
function LineList({ title, lines }: { title: string; lines: string[] }) {
  if (lines.length === 0) return null
  return (
    <details className="mt-2" open={lines.length <= OPEN_LIST_LINES}>
      <summary className="cursor-pointer">{title}</summary>
      <ul className="mt-1 list-inside list-disc" aria-label={title}>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </details>
  )
}

/**
 * The first people as they will be recorded: a column taken for another or an accent lost shows here,
 * before thousands of records hold it.
 */
function ImportPreview({ rows }: { rows: readonly PatientImportRow[] }) {
  return (
    <div className="flex flex-col gap-1">
      <p>{S.patientImport.previewHint}</p>
      <Table caption={S.patientImport.previewTitle} captionHidden>
        <thead>
          <tr>
            {[
              S.patient.family,
              S.patient.given,
              S.patient.gender,
              S.patient.birthDate,
              S.patient.phone,
              S.patient.village,
            ].map((heading) => (
              <th key={heading} scope="col" className={TH_CLASS}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, PREVIEW_ROWS).map((row) => (
            <tr key={row.line} className={TR_CLASS}>
              <td className={TD_CLASS}>{row.family}</td>
              <td className={TD_CLASS}>{row.given.join(' ')}</td>
              <td className={TD_CLASS}>{genderLabel(row.gender)}</td>
              <td className={TD_CLASS}>{birthDateLabel(row.birth)}</td>
              <td className={TD_CLASS}>{row.phone}</td>
              <td className={TD_CLASS}>{row.village}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  )
}
