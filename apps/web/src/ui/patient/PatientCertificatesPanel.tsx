import { useCallback, useState } from 'react'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { CircleCheck, FilePen, FileText, Plus, ShieldAlert, ShieldCheck } from 'lucide-react'
import {
  FIELD_CLASS,
  FIELD_LABEL_CLASS,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
  Button,
  Card,
  Table,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type {
  CertificateFields,
  CertificateTemplateId,
  FitnessConclusion,
  MedicalCertificate,
  Patient,
} from '@kenelafia/domain/entities'
import {
  createCertificateDraft,
  issueCertificate,
  listPatientCertificates,
  updateCertificateDraft,
} from '@/repo/certificates'
import { emptyFieldsFor, CERTIFICATE_TEMPLATE_IDS } from '@/clinical/certificateTemplates'
import { verifyCertificateIntegrity } from '@/clinical/certificateSeal'
import {
  buildCertificatePrintData,
  PrintCertificate,
  type CertificatePrintData,
} from '@/reports/PrintCertificate'
import { userFacingError } from '@/ui/common/errorMessage'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { ROW_ACTION_CLASS, StatusMark } from './registerParts'

/** Patient certificates: create draft → issue & sign → print. Authored from the patient chart. */
export function PatientCertificatesPanel({
  rt,
  site,
  session,
  patient,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  patient: Patient
}) {
  // The integrity verdicts are read with the list, in the same load, so the stale-response guard
  // covers both: a slow verification for a previous patient can never stamp this one's certificates.
  const loadCertificates = useCallback(async () => {
    const rows = await listPatientCertificates(rt.db, rt.repos, patient.id)
    const integrity: Record<string, boolean> = {}
    for (const c of rows) {
      if (c.status === 'issued') integrity[c.id] = await verifyCertificateIntegrity(c)
    }
    return { rows, integrity }
  }, [rt, patient.id])
  const { data, loadError, reload } = useLoadable(loadCertificates)
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<MedicalCertificate | null>(null)
  const [creating, setCreating] = useState(false)
  const [templateId, setTemplateId] = useState<CertificateTemplateId>('sick-leave')
  const [fields, setFields] = useState<CertificateFields>(emptyFieldsFor('sick-leave'))
  const [notes, setNotes] = useState('')
  const [printing, setPrinting] = useState<CertificatePrintData | null>(null)

  const canWrite = sessionCan(session, 'certificate:write')

  function startCreate() {
    setCreating(true)
    setEditing(null)
    setTemplateId('sick-leave')
    setFields(emptyFieldsFor('sick-leave'))
    setNotes('')
    setError(null)
  }

  function startEdit(cert: MedicalCertificate) {
    setCreating(false)
    setEditing(cert)
    setTemplateId(cert.templateId)
    setFields(cert.fields)
    setNotes(cert.notes ?? '')
    setError(null)
  }

  function cancelEditor() {
    setCreating(false)
    setEditing(null)
    setError(null)
  }

  function onTemplateChange(next: CertificateTemplateId) {
    setTemplateId(next)
    setFields(emptyFieldsFor(next))
  }

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await action()
      await reload()
    } catch (e) {
      setError(userFacingError(e, S.certificates.invalidFields))
    }
    setBusy(false)
  }

  async function saveDraft() {
    await run(async () => {
      if (editing) {
        await updateCertificateDraft(rt.db, rt.repos, editing.id, { fields, notes }, session.ctx)
        setEditing(null)
      } else {
        const created = await createCertificateDraft(
          rt.db,
          rt.repos,
          { patientId: patient.id, templateId, fields, notes },
          session.ctx,
        )
        setCreating(false)
        setEditing(created)
      }
    })
  }

  async function issue() {
    if (!(await confirm({ message: S.certificates.issueConfirm }))) return
    await run(async () => {
      let id = editing?.id
      if (!id) {
        const created = await createCertificateDraft(
          rt.db,
          rt.repos,
          { patientId: patient.id, templateId, fields, notes },
          session.ctx,
        )
        id = created.id
      } else {
        await updateCertificateDraft(rt.db, rt.repos, id, { fields, notes }, session.ctx)
      }
      await issueCertificate(rt.db, rt.repos, id, session.ctx)
      cancelEditor()
    })
  }

  async function printCert(cert: MedicalCertificate) {
    setBusy(true)
    setError(null)
    try {
      setPrinting(await buildCertificatePrintData(cert, patient))
    } catch (e) {
      setError(userFacingError(e))
    }
    setBusy(false)
  }

  if (loadError) return <LoadErrorCard message={loadError} onRetry={() => void reload()} />
  if (data == null) return <ListSkeleton rows={3} />
  const { rows: list, integrity } = data

  const showEditor = creating || editing != null

  return (
    <Card
      title={S.certificates.title}
      icon={<FileText size={16} />}
      description={S.certificates.subtitle}
      action={
        canWrite && !showEditor ? (
          <Button variant="secondary" onPress={startCreate}>
            <Plus size={16} aria-hidden /> {S.certificates.new}
          </Button>
        ) : null
      }
      bodyClassName="flex flex-col gap-4"
    >
      {error ? (
        <p role="alert" className="text-sm text-alert">
          {error}
        </p>
      ) : null}

      {!canWrite ? <p className="text-sm text-muted">{S.certificates.forbidden}</p> : null}

      {showEditor && canWrite ? (
        <CertificateEditor
          templateId={templateId}
          fields={fields}
          notes={notes}
          busy={busy}
          allowTemplateChange={!editing}
          onTemplateChange={onTemplateChange}
          onFieldsChange={setFields}
          onNotesChange={setNotes}
          onSaveDraft={() => void saveDraft()}
          onIssue={() => void issue()}
          onCancel={cancelEditor}
        />
      ) : null}

      {list.length === 0 && !showEditor ? (
        <p className="text-sm text-muted">{S.certificates.none}</p>
      ) : null}

      {list.length > 0 ? (
        <Table caption={S.certificates.title} captionHidden>
          <thead>
            <tr>
              <th className={TH_CLASS}>{S.certificates.chooseTemplate}</th>
              <th className={TH_CLASS}>{S.certificates.colNumber}</th>
              <th className={TH_CLASS}>{S.common.columnDate}</th>
              <th className={TH_CLASS}>{S.common.columnStatus}</th>
              <th className={TH_CLASS}>
                <span className="sr-only">{S.common.columnActions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {list.map((c) => (
              <tr key={c.id} className={TR_CLASS}>
                <td className={`${TD_CLASS} font-medium text-ink`}>
                  {S.certificates.templates[c.templateId]}
                </td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {c.readableId ?? ''}
                </td>
                <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted`}>
                  {formatRecordedDate(c.issuedAt ?? c.updatedAt)}
                </td>
                <td className={TD_CLASS}>
                  {c.status === 'draft' ? (
                    <StatusMark icon={FilePen} tone="warn">
                      {S.certificates.draftBadge}
                    </StatusMark>
                  ) : (
                    <span className="flex flex-col gap-1">
                      <StatusMark icon={CircleCheck}>{S.certificates.statusIssued}</StatusMark>
                      {c.signature ? (
                        <span className="text-xs text-muted">
                          {fmt(S.certificates.signedOn, {
                            date: formatRecordedDate(c.signature.signedAt),
                            name: c.signature.signatoryName,
                          })}
                        </span>
                      ) : null}
                      {integrity[c.id] === false ? (
                        <StatusMark icon={ShieldAlert} tone="alert">
                          {S.certificates.integrityBroken}
                        </StatusMark>
                      ) : integrity[c.id] === true ? (
                        <span className="text-xs">
                          <StatusMark icon={ShieldCheck} tone="ok">
                            {S.certificates.integrityOk}
                          </StatusMark>
                        </span>
                      ) : null}
                    </span>
                  )}
                </td>
                <td className={`${TD_CLASS} space-x-1 whitespace-nowrap text-right`}>
                  {c.status === 'draft' && canWrite ? (
                    <Button
                      variant="quiet"
                      className={ROW_ACTION_CLASS}
                      onPress={() => startEdit(c)}
                      isDisabled={busy}
                    >
                      {S.common.edit}
                    </Button>
                  ) : null}
                  <Button
                    variant="quiet"
                    className={ROW_ACTION_CLASS}
                    onPress={() => void printCert(c)}
                    isDisabled={busy}
                  >
                    {S.certificates.print}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : null}

      {printing ? (
        <PrintCertificate data={printing} site={site} onClose={() => setPrinting(null)} />
      ) : null}
    </Card>
  )
}

function CertificateEditor({
  templateId,
  fields,
  notes,
  busy,
  allowTemplateChange,
  onTemplateChange,
  onFieldsChange,
  onNotesChange,
  onSaveDraft,
  onIssue,
  onCancel,
}: {
  templateId: CertificateTemplateId
  fields: CertificateFields
  notes: string
  busy: boolean
  allowTemplateChange: boolean
  onTemplateChange: (t: CertificateTemplateId) => void
  onFieldsChange: (f: CertificateFields) => void
  onNotesChange: (n: string) => void
  onSaveDraft: () => void
  onIssue: () => void
  onCancel: () => void
}) {
  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.certificates.chooseTemplate}</span>
        <select
          className={FIELD_CLASS}
          value={templateId}
          disabled={!allowTemplateChange || busy}
          onChange={(e) => onTemplateChange(e.target.value as CertificateTemplateId)}
        >
          {CERTIFICATE_TEMPLATE_IDS.map((id) => (
            <option key={id} value={id}>
              {S.certificates.templates[id]}
            </option>
          ))}
        </select>
      </label>

      <TemplateFields fields={fields} busy={busy} onChange={onFieldsChange} />

      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.certificates.fields.notes}</span>
        <textarea
          className={`${FIELD_CLASS} min-h-16`}
          value={notes}
          disabled={busy}
          onChange={(e) => onNotesChange(e.target.value)}
        />
      </label>

      <div className="flex flex-wrap gap-2">
        <Button onPress={onSaveDraft} isDisabled={busy}>
          {S.certificates.saveDraft}
        </Button>
        <Button onPress={onIssue} isDisabled={busy}>
          {S.certificates.issue}
        </Button>
        <Button variant="quiet" onPress={onCancel} isDisabled={busy}>
          {S.certificates.cancel}
        </Button>
      </div>
    </div>
  )
}

function TemplateFields({
  fields,
  busy,
  onChange,
}: {
  fields: CertificateFields
  busy: boolean
  onChange: (f: CertificateFields) => void
}) {
  if (fields.templateId === 'sick-leave') {
    return (
      <div className="grid gap-4 sm:grid-cols-2">
        <DateField
          label={S.certificates.fields.startDate}
          value={fields.startDate}
          disabled={busy}
          onChange={(startDate) => onChange({ ...fields, startDate })}
        />
        <DateField
          label={S.certificates.fields.endDate}
          value={fields.endDate}
          disabled={busy}
          onChange={(endDate) => onChange({ ...fields, endDate })}
        />
        <label className="flex items-center gap-2 text-sm text-ink sm:col-span-2">
          <input
            type="checkbox"
            className="size-4 accent-ink"
            checked={fields.partial === true}
            disabled={busy}
            onChange={(e) => onChange({ ...fields, partial: e.target.checked ? true : undefined })}
          />
          {S.certificates.fields.partial}
        </label>
        <label className="flex flex-col gap-2 sm:col-span-2">
          <span className={FIELD_LABEL_CLASS}>{S.certificates.fields.reasonNote}</span>
          <input
            className={FIELD_CLASS}
            value={fields.reasonNote ?? ''}
            disabled={busy}
            onChange={(e) => onChange({ ...fields, reasonNote: e.target.value })}
          />
        </label>
      </div>
    )
  }
  if (fields.templateId === 'attendance') {
    return (
      <div className="grid gap-4 sm:grid-cols-3">
        <DateField
          label={S.certificates.fields.presenceDate}
          value={fields.presenceDate}
          disabled={busy}
          onChange={(presenceDate) => onChange({ ...fields, presenceDate })}
        />
        <label className="flex flex-col gap-2">
          <span className={FIELD_LABEL_CLASS}>{S.certificates.fields.timeFrom}</span>
          <input
            type="time"
            className={FIELD_CLASS}
            value={fields.timeFrom ?? ''}
            disabled={busy}
            onChange={(e) => onChange({ ...fields, timeFrom: e.target.value || undefined })}
          />
        </label>
        <label className="flex flex-col gap-2">
          <span className={FIELD_LABEL_CLASS}>{S.certificates.fields.timeTo}</span>
          <input
            type="time"
            className={FIELD_CLASS}
            value={fields.timeTo ?? ''}
            disabled={busy}
            onChange={(e) => onChange({ ...fields, timeTo: e.target.value || undefined })}
          />
        </label>
      </div>
    )
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <DateField
        label={S.certificates.fields.examinedOn}
        value={fields.examinedOn}
        disabled={busy}
        onChange={(examinedOn) => onChange({ ...fields, examinedOn })}
      />
      <label className="flex flex-col gap-2">
        <span className={FIELD_LABEL_CLASS}>{S.certificates.fields.conclusion}</span>
        <select
          className={FIELD_CLASS}
          value={fields.conclusion}
          disabled={busy}
          onChange={(e) => onChange({ ...fields, conclusion: e.target.value as FitnessConclusion })}
        >
          <option value="fit">{S.certificates.fitness.fit}</option>
          <option value="unfit">{S.certificates.fitness.unfit}</option>
          <option value="fit-with-restrictions">{S.certificates.fitness.fitWithRestrictions}</option>
        </select>
      </label>
      {fields.conclusion === 'fit-with-restrictions' ? (
        <label className="flex flex-col gap-2 sm:col-span-2">
          <span className={FIELD_LABEL_CLASS}>{S.certificates.fields.restrictionsNote}</span>
          <input
            className={FIELD_CLASS}
            value={fields.restrictionsNote ?? ''}
            disabled={busy}
            onChange={(e) => onChange({ ...fields, restrictionsNote: e.target.value })}
          />
        </label>
      ) : null}
      <DateField
        label={S.certificates.fields.validUntil}
        value={fields.validUntil ?? ''}
        disabled={busy}
        onChange={(validUntil) => onChange({ ...fields, validUntil: validUntil || undefined })}
      />
    </div>
  )
}

function DateField({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string
  value: string
  disabled: boolean
  onChange: (v: string) => void
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className={FIELD_LABEL_CLASS}>{label}</span>
      <input
        type="date"
        className={FIELD_CLASS}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}
