import { useCallback, useState, type FormEvent } from 'react'
import { useLoadable } from '../common/useLoadable'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { AlertTriangle, Camera, CircleX, Clock, FileCheck2, FilePen, Plus } from 'lucide-react'
import {
  Alert,
  AreaField,
  Button,
  Card,
  Field,
  NativeSelect,
  SectionHeading,
  Table,
  TD_CLASS,
  TH_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { WriteContext } from '@/repo/repository'
import type { ImagingModality, ImagingOrder, Patient } from '@kenelafia/domain/entities'
import {
  orderImaging,
  markImagesAcquired,
  recordImagingReport,
  cancelImagingOrder,
  listPendingImagingOrders,
  listRecentReportedImagingOrders,
} from '@/repo/imaging'
import { IMAGING_MODALITIES } from '@kenelafia/domain/imaging'
import { ImagingOrderAttachmentsPanel } from '@/ui/imaging/ImagingOrderAttachmentsPanel'
import { sessionCan } from '@/auth/session'
import { formatPatientName } from '@/ui/patient/patientLabels'
import { PatientIdentityBanner } from '@/ui/patient/PatientIdentityBanner'
import { QueueBody } from '@/ui/common/QueueBody'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { modalityLabel } from '@/ui/imaging/imagingLabels'
import { ImagingReportSignature } from '@/ui/imaging/ImagingReportSignature'
import { useIdentityFlags } from '@/ui/imaging/useIdentityFlags'
import { RowAction, RowStatus } from '@/ui/screens/RowAction'
import { usePatientQuickSearch } from '@/ui/patient/usePatientQuickSearch'
import { PatientPicker } from '@/ui/patient/PatientPicker'

/**
 * Imaging module (palier 1), fully offline. Queue of exam requests, image acquisition, clinical
 * photos attached via the existing encrypted attachment chain, and a nominatively signed radiology
 * report (same signature circuit as any clinical report). DICOM/PACS is palier 2.
 */
export function ImagingScreen({ rt, session, nav }: ModuleScreenProps) {
  const confirm = useConfirm()
  const [mode, setMode] = useState<'list' | 'new' | { kind: 'report'; order: ImagingOrder }>('list')
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [pend, rep] = await Promise.all([
      listPendingImagingOrders(rt.db, rt.repos),
      listRecentReportedImagingOrders(rt.db, rt.repos, 8),
    ])
    const patients = await hydratePatientsById(
      (id) => rt.repos.patients.get(id),
      [...pend, ...rep].map((o) => o.patientId),
    )
    return { pending: pend, reported: rep, patients }
  }, [rt])
  // A failed read is an alert, never "no pending exam".
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  const pending = data?.pending ?? null
  const reported = data?.reported ?? []
  const patients = data?.patients ?? new Map<string, Patient>()

  // A peer workstation's new/updated imaging order shows up within one sync cycle.
  useRefreshOnSyncApplied(reload)

  const name = (id: string) => {
    const p = patients.get(id)
    return p ? formatPatientName(p) : id.slice(0, 8)
  }
  const openPatient = (patientId: string) => nav.dispatch({ kind: 'open-patient', patientId })

  async function acquire(o: ImagingOrder) {
    await markImagesAcquired(rt.db, rt.repos, o.id, session.ctx)
    void reload()
  }

  async function cancel(o: ImagingOrder) {
    if (!(await confirm({ message: S.imaging.cancelConfirm, danger: true }))) return
    await cancelImagingOrder(rt.db, rt.repos, o.id, session.ctx)
    void reload()
  }

  // Signing a report is a senior/physician act (`imaging:report`); the button is shown only to holders,
  // the repository enforces the guard again.
  const canReport = sessionCan(session, 'imaging:report')

  return (
    <div className="flex flex-col gap-8">
      {/* A form brings its own title: the patient's identity band once a patient is chosen. */}
      {mode === 'list' ? (
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-ink">{S.imaging.title}</h1>
            <p className="mt-1 text-sm text-muted">{S.imaging.hint}</p>
          </div>
          <Button
            variant="primary"
            onPress={() => {
              setNotice(null)
              setMode('new')
            }}
          >
            <Plus size={16} aria-hidden /> {S.imaging.newOrder}
          </Button>
        </div>
      ) : null}

      {notice ? <Alert tone="info">{notice}</Alert> : null}

      {mode === 'new' ? (
        <NewOrderForm
          rt={rt}
          ctx={session.ctx}
          onCancel={() => setMode('list')}
          onOrdered={(pname) => {
            setMode('list')
            setNotice(fmt(S.imaging.orderedFor, { name: pname }))
            void reload()
          }}
        />
      ) : typeof mode === 'object' ? (
        <ReportForm
          rt={rt}
          session={session}
          order={mode.order}
          patient={patients.get(mode.order.patientId)}
          canReport={canReport}
          onCancel={() => setMode('list')}
          onSaved={() => {
            setMode('list')
            setNotice(S.imaging.reportSaved)
            void reload()
          }}
        />
      ) : null}

      <Card
        title={
          <>
            {S.imaging.pendingTitle}
            <span className="ml-2 font-normal text-muted tabular-nums">{pending?.length ?? '…'}</span>
          </>
        }
      >
        <QueueBody
          loading={pending == null}
          empty={(pending?.length ?? 0) === 0}
          emptyMessage={S.imaging.pendingEmpty}
          loadError={loadError}
        >
          {/* Sized by its section, not by its rows: a wide table scrolls in its own region. */}
          <Table caption={S.imaging.pendingTitle} captionHidden>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {S.common.date}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.common.patient}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.imaging.modality}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.common.status}
                </th>
                <th scope="col" className={TH_CLASS}>
                  <span className="sr-only">{S.common.actions}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {(pending ?? []).map((o) => (
                <tr key={o.id} className={TR_CLASS}>
                  <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                    {formatRecordedDay(o.orderedAt)}
                  </td>
                  <td className={TD_CLASS}>
                    <PatientLink name={name(o.patientId)} onOpen={() => openPatient(o.patientId)} />
                  </td>
                  <td className={TD_CLASS}>
                    <ExamLabel order={o} />
                  </td>
                  <td className={`${TD_CLASS} whitespace-nowrap`}>
                    {o.status === 'acquired' ? (
                      <RowStatus
                        icon={Camera}
                        label={S.imaging.statusAcquired}
                        className="font-semibold text-ink"
                      />
                    ) : (
                      <RowStatus icon={Clock} label={S.imaging.statusRequested} className="text-muted" />
                    )}
                  </td>
                  <td className="px-3 align-baseline">
                    <div className="flex justify-end gap-1 whitespace-nowrap">
                      {o.status === 'requested' ? (
                        <RowAction
                          icon={Camera}
                          label={S.imaging.markAcquired}
                          onPress={() => void acquire(o)}
                        />
                      ) : null}
                      {canReport ? (
                        <RowAction
                          icon={FilePen}
                          label={S.imaging.writeReport}
                          onPress={() => setMode({ kind: 'report', order: o })}
                        />
                      ) : null}
                      <RowAction
                        icon={CircleX}
                        label={S.imaging.cancel}
                        danger
                        onPress={() => void cancel(o)}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </QueueBody>
      </Card>

      {reported.length > 0 ? (
        <Card title={S.imaging.reportedTitle}>
          <Table caption={S.imaging.reportedTitle} captionHidden>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {S.common.date}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.common.patient}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.imaging.modality}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.imaging.conclusion}
                </th>
              </tr>
            </thead>
            <tbody>
              {reported.map((o) => (
                <tr key={o.id} className={TR_CLASS}>
                  <td className={`${TD_CLASS} whitespace-nowrap text-muted tabular-nums`}>
                    {formatRecordedDay(o.orderedAt)}
                  </td>
                  <td className={TD_CLASS}>
                    <PatientLink name={name(o.patientId)} onOpen={() => openPatient(o.patientId)} />
                  </td>
                  <td className={TD_CLASS}>
                    <ExamLabel order={o} />
                  </td>
                  <td className={TD_CLASS}>
                    {o.reportConclusion ? (
                      <p className="whitespace-pre-wrap text-ink">{o.reportConclusion}</p>
                    ) : null}
                    {/* A status, not an attestation: the shield belongs to ImagingReportSignature,
                        which shows it only once the report seal has been recomputed. */}
                    <div className="mt-1">
                      <ImagingReportSignature order={o} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}
    </div>
  )
}

/**
 * The patient's name in a register line: it opens the chart. `inline-flex` puts its baseline on
 * its first line (a plain button's is its last), so a wrapped name stays level with the date.
 */
function PatientLink({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="inline-flex rounded-sm text-left font-semibold text-ink underline-offset-2 hover:underline"
    >
      {name}
    </button>
  )
}

/** The exam asked for: its modality, and the body region when the request names one. */
function ExamLabel({ order }: { order: ImagingOrder }) {
  return (
    <>
      {modalityLabel(order.modality)}
      {order.bodySite ? <span className="text-muted"> · {order.bodySite}</span> : null}
    </>
  )
}

/** New imaging request: patient search + modality + clinical indication + body site. */
function NewOrderForm({
  rt,
  ctx,
  onCancel,
  onOrdered,
}: {
  rt: ModuleScreenProps['rt']
  ctx: WriteContext
  onCancel: () => void
  onOrdered: (patientName: string) => void
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Patient | null>(null)
  const results = usePatientQuickSearch(rt, query, selected !== null)
  const flags = useIdentityFlags(rt, selected?.id)
  const [modality, setModality] = useState<ImagingModality>('radiography')
  const [indication, setIndication] = useState('')
  const [bodySite, setBodySite] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!selected || indication.trim() === '') return
    setBusy(true)
    try {
      await orderImaging(
        rt.db,
        rt.repos,
        {
          patientId: selected.id,
          modality,
          indication: indication.trim(),
          bodySite: bodySite.trim() || undefined,
        },
        ctx,
      )
      onOrdered(formatPatientName(selected))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-6">
      {!selected ? (
        <>
          <h1 className="text-xl font-semibold text-ink">{S.imaging.newOrder}</h1>
          <PatientPicker
            label={S.imaging.searchPatient}
            query={query}
            onQuery={setQuery}
            results={results}
            onPick={setSelected}
          />
        </>
      ) : (
        <>
          <PatientIdentityBanner
            patient={selected}
            hasOngoingPregnancy={flags.hasOngoingPregnancy}
            activeAllergyCount={flags.activeAllergyCount}
          />
          <SectionHeading size="lg" title={S.imaging.newOrder} />
          <div className="flex max-w-2xl flex-col gap-4">
            <NativeSelect
              label={S.imaging.modality}
              value={modality}
              onChange={(e) => setModality(e.target.value as ImagingModality)}
            >
              {IMAGING_MODALITIES.map((m) => (
                <option key={m} value={m}>
                  {modalityLabel(m)}
                </option>
              ))}
            </NativeSelect>
            <AreaField
              label={S.imaging.indication}
              value={indication}
              onChange={setIndication}
              rows={2}
              placeholder={S.imaging.indicationPlaceholder}
            />
            <Field
              label={S.imaging.bodySite}
              value={bodySite}
              onChange={setBodySite}
              placeholder={S.imaging.bodySitePlaceholder}
            />
          </div>
        </>
      )}
      <div className="flex flex-wrap gap-2">
        {selected ? (
          <Button type="submit" variant="primary" isDisabled={busy || indication.trim() === ''}>
            {busy ? S.common.loading : S.imaging.createOrder}
          </Button>
        ) : null}
        <Button variant="quiet" onPress={onCancel}>
          {S.imaging.cancel}
        </Button>
      </div>
    </form>
  )
}

/** Attach images (existing encrypted chain) + write and SIGN the radiology report. */
function ReportForm({
  rt,
  session,
  order,
  patient,
  canReport,
  onCancel,
  onSaved,
}: {
  rt: ModuleScreenProps['rt']
  session: ModuleScreenProps['session']
  order: ImagingOrder
  patient: Patient | undefined
  canReport: boolean
  onCancel: () => void
  onSaved: () => void
}) {
  const [findings, setFindings] = useState(order.reportFindings ?? '')
  const [conclusion, setConclusion] = useState(order.reportConclusion ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const flags = useIdentityFlags(rt, order.patientId)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (conclusion.trim() === '') {
      setError(S.imaging.reportEmpty)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await recordImagingReport(
        rt.db,
        rt.repos,
        order.id,
        // Pass the trimmed draft (including '') so the repo can clear prior findings; do not
        // coerce empty → undefined here or a re-report silently keeps the old text.
        { findings: findings.trim(), conclusion: conclusion.trim() },
        session.ctx,
      )
      onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {patient ? (
        <PatientIdentityBanner
          patient={patient}
          hasOngoingPregnancy={flags.hasOngoingPregnancy}
          activeAllergyCount={flags.activeAllergyCount}
        />
      ) : null}
      <div className="flex flex-col gap-3">
        {/* The band's name is the page title; without a patient row the task is. */}
        {patient ? (
          <h2 className="text-lg font-semibold text-ink">{S.imaging.writeReport}</h2>
        ) : (
          <h1 className="text-xl font-semibold text-ink">{S.imaging.writeReport}</h1>
        )}
        <p className="text-sm text-muted">
          <ExamLabel order={order} /> ·{' '}
          <span className="tabular-nums">{formatRecordedDay(order.orderedAt)}</span>
        </p>
        {order.indication ? (
          <div className="flex max-w-prose flex-col gap-1">
            <p className="text-sm text-muted">{S.imaging.indication}</p>
            <p className="text-base break-words whitespace-pre-wrap text-ink">{order.indication}</p>
          </div>
        ) : null}
      </div>

      <ImagingOrderAttachmentsPanel rt={rt} session={session} order={order} />

      {canReport ? (
        <form onSubmit={(e) => void submit(e)} className="flex max-w-2xl flex-col gap-4">
          <AreaField label={S.imaging.findings} value={findings} onChange={setFindings} rows={4} />
          <AreaField label={S.imaging.conclusion} value={conclusion} onChange={setConclusion} rows={2} />
          {error ? (
            <p role="alert" className="flex items-center gap-1 text-sm text-alert">
              <AlertTriangle size={16} aria-hidden /> {error}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" isDisabled={busy || conclusion.trim() === ''}>
              <FileCheck2 size={16} aria-hidden /> {busy ? S.common.loading : S.imaging.signReport}
            </Button>
            <Button variant="quiet" onPress={onCancel}>
              {S.imaging.cancel}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-2">
          <Button variant="quiet" onPress={onCancel}>
            {S.imaging.cancel}
          </Button>
        </div>
      )}
    </div>
  )
}
