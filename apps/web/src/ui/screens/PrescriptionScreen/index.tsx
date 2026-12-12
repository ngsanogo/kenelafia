import { useCallback, useEffect, useState } from 'react'
import { useLoadable } from '@/ui/common/useLoadable'
import { TemplatesCard } from '../PrescriptionTemplates'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { AlertTriangle, Plus } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { useRefreshOnSyncApplied } from '@/ui/common/useRefreshOnSyncApplied'
import type { ModuleScreenProps } from '@/ui/modules/contract'
import type { Patient, Prescription } from '@kenelafia/domain/entities'
import {
  cancelPrescription,
  listActivePrescriptions,
  verifyPrescriptionSeal,
} from '@/repo/prescriptions'
import { userFacingError } from '@/ui/common/errorMessage'
import { professionalNumber, staffName } from '@/auth/practitioners'
import { PrintPrescription } from '@/reports/PrintPrescription'
import { hydratePatientsById } from '@/ui/common/hydratePatients'
import { resolveMerged, survivorIdOf } from '@/repo/patients'
import { PrescriptionSafetyScope } from '@/ui/screens/PrescriptionSafetyScope'
import { ActivePrescriptionsCard } from './ActivePrescriptionsCard'
import { NewPrescriptionForm } from './NewPrescriptionForm'

/**
 * PRESCRIPTION screen (e-prescribing), fully offline: a board of active prescriptions, plus a form
 * to prescribe from a catalog (or free lines) with an entered posology per line, then print.
 *
 * §7 STOP POINT: cross-checks the prescription against recorded allergies, dose against weight and
 * age, pregnancy contraindications by trimester, and a curated, non-exhaustive set of drug
 * interactions. The prescriber owns the clinical content either way.
 */
export function PrescriptionScreen({ rt, site, session, nav, intent }: ModuleScreenProps) {
  const confirm = useConfirm()
  const [mode, setMode] = useState<'list' | 'new' | 'revise'>('list')
  const [prefill, setPrefill] = useState<{
    patient: Patient
    encounterId?: string
    /** A renewal: the past prescription whose lines start the new one. */
    renewing?: Prescription
  } | null>(null)
  /** Active prescription being revised — locked patient + prefilled lines/notes. */
  const [revising, setRevising] = useState<Prescription | null>(null)
  /**
   * The visit "Prescrire" was pressed from. Issuing (or giving up) goes back to it: the clinician
   * was mid-consultation, and landing on the list of every active prescription lost the visit.
   */
  const [fromVisit, setFromVisit] = useState<{ patientId: string; encounterId: string } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** A failed cancel / revise / print, said where it happened instead of an unhandled rejection. */
  const [error, setError] = useState<string | null>(null)
  const [printing, setPrinting] = useState<{
    prescription: Prescription
    patient: Patient
    prescriberName: string
    prescriberNumber?: string
    integrityVerified: boolean
  } | null>(null)

  const load = useCallback(async () => {
    const list = await listActivePrescriptions(rt.db, rt.repos)
    const patients = await hydratePatientsById(
      rt.repos,
      list.map((p) => p.patientId),
    )
    // A green seal badge must mean verifyPrescriptionSeal passed — never the mere presence of a
    // seal field (cleartext metadata can be copied without the content hash matching).
    const sealEntries = await Promise.all(
      list.map(async (rx) => [rx.id, await verifyPrescriptionSeal(rx)] as const),
    )
    return { active: list, patients, seals: new Map(sealEntries) }
  }, [rt])
  // A failed read is an alert, never "no active prescription".
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.errors.generic })
  const active = data?.active ?? null
  const patients = data?.patients ?? new Map<string, Patient>()
  const seals = data?.seals ?? new Map<string, boolean>()

  // A peer workstation's new/cancelled prescription shows up within one sync cycle.
  useRefreshOnSyncApplied(reload)

  /**
   * A renewal starts a NEW prescription from a past one's lines, for the same patient, under the
   * renewer's name and through the whole safety barrier; it supersedes nothing. A prescription
   * whose seal does not verify is not used: its lines may not be what was signed.
   */
  const renewalOf = useCallback(
    async (prescriptionId: string, patientId: string): Promise<Prescription | null> => {
      const original = await rt.repos.prescriptions.get(prescriptionId)
      if (!original) return null
      // Noted on a record merged since, it is still this patient's.
      const [theirs, asked] = await Promise.all([
        survivorIdOf(rt.db, original.patientId),
        survivorIdOf(rt.db, patientId),
      ])
      if (theirs !== asked) return null
      if (!(await verifyPrescriptionSeal(original))) {
        setError(S.prescription.renewSealBroken)
        return null
      }
      return original
    },
    [rt],
  )

  useEffect(() => {
    if (intent?.kind !== 'new-prescription') return
    void (async () => {
      try {
        const p = await resolveMerged(rt.repos, intent.patientId)
        if (!p) return
        const renewing = intent.renewOf ? await renewalOf(intent.renewOf, p.id) : null
        if (intent.renewOf && !renewing) return
        setPrefill({ patient: p, encounterId: intent.encounterId, ...(renewing ? { renewing } : {}) })
        setFromVisit(intent.encounterId ? { patientId: p.id, encounterId: intent.encounterId } : null)
        setMode('new')
      } catch (err) {
        setError(userFacingError(err))
      }
    })()
  }, [intent, rt, renewalOf])

  async function cancel(rx: Prescription) {
    if (!(await confirm({ message: S.prescription.cancelConfirm, danger: true }))) return
    setError(null)
    try {
      await cancelPrescription(rt.db, rt.repos, rx.id, session.ctx)
      setNotice(S.prescription.cancelled)
    } catch (err) {
      setNotice(null)
      setError(userFacingError(err, S.prescription.cancelFailed))
    }
    void reload()
  }

  async function openRevise(rx: Prescription) {
    if (!(await confirm({ message: S.prescription.reviseConfirm }))) return
    setError(null)
    try {
      // Re-verified here, not read from the list's map: the revision is prefilled from these lines
      // and sealed under the reviser's name, so tampered lines must not even reach the form.
      // `revisePrescription` refuses the same case on its own.
      if (!(await verifyPrescriptionSeal(rx))) {
        setError(S.prescription.reviseSealBroken)
        return
      }
      const patient = patients.get(rx.patientId) ?? (await resolveMerged(rt.repos, rx.patientId))
      if (!patient) return
      setNotice(null)
      setRevising(rx)
      setPrefill({ patient, encounterId: rx.encounterId })
      setMode('revise')
    } catch (err) {
      setError(userFacingError(err))
    }
  }

  async function openRenew(rx: Prescription) {
    setError(null)
    try {
      const renewing = await renewalOf(rx.id, rx.patientId)
      const patient = patients.get(rx.patientId) ?? (await resolveMerged(rt.repos, rx.patientId))
      if (!renewing || !patient) return
      setNotice(null)
      setPrefill({ patient, renewing })
      setMode('new')
    } catch (err) {
      setError(userFacingError(err))
    }
  }

  async function openPrint(rx: Prescription) {
    setError(null)
    try {
      const patient = patients.get(rx.patientId) ?? (await resolveMerged(rt.repos, rx.patientId))
      if (!patient) return
      const prescriberName = await staffName(rt, rx.prescriberId)
      setPrinting({
        prescription: rx,
        patient,
        prescriberName: prescriberName ?? '—',
        prescriberNumber: await professionalNumber(rt, rx.prescriberId),
        // Re-verified at print time, not read from the list's map: the paper is what leaves the room.
        integrityVerified: await verifyPrescriptionSeal(rx),
      })
    } catch (err) {
      setError(userFacingError(err))
    }
  }

  function leaveForm() {
    setMode('list')
    setPrefill(null)
    setRevising(null)
  }

  /** Back to the visit the prescription was started from, if any. True when it navigated. */
  function backToVisit(): boolean {
    if (!fromVisit) return false
    nav.dispatch({ kind: 'open-patient', ...fromVisit })
    return true
  }

  return (
    <div className="flex flex-col gap-8">
      {/* The form brings its own title: the patient's identity band once a patient is chosen. */}
      {mode === 'list' ? (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-xl font-semibold text-ink">{S.prescription.title}</h1>
              <p className="mt-1 text-sm text-muted">{S.prescription.hint}</p>
            </div>
            <Button
              variant="primary"
              onPress={() => {
                setNotice(null)
                setMode('new')
              }}
            >
              <Plus size={16} aria-hidden /> {S.prescription.newRx}
            </Button>
          </div>
          <PrescriptionSafetyScope />
        </>
      ) : null}

      {notice ? <Alert tone="info">{notice}</Alert> : null}
      {error ? (
        <Alert tone="error" role="alert" icon={<AlertTriangle size={16} aria-hidden />}>
          {error}
        </Alert>
      ) : null}

      {mode === 'new' || mode === 'revise' ? (
        <NewPrescriptionForm
          rt={rt}
          ctx={session.ctx}
          session={session}
          initialPatient={prefill?.patient}
          encounterId={prefill?.encounterId}
          renewing={prefill?.renewing ?? null}
          revising={revising}
          onCancel={() => {
            if (!backToVisit()) leaveForm()
          }}
          onIssued={(pname) => {
            if (backToVisit()) return
            const wasRevise = revising !== null
            leaveForm()
            setNotice(
              fmt(wasRevise ? S.prescription.revisedFor : S.prescription.issuedFor, {
                name: pname,
              }),
            )
            void reload()
          }}
          onFailed={() => {
            leaveForm()
            setNotice(S.prescription.reviseFailed)
            void reload()
          }}
        />
      ) : null}

      <ActivePrescriptionsCard
        active={active}
        patients={patients}
        seals={seals}
        loadError={loadError}
        nav={nav}
        onPrint={(rx) => void openPrint(rx)}
        onRenew={(rx) => void openRenew(rx)}
        onRevise={(rx) => void openRevise(rx)}
        onCancel={(rx) => void cancel(rx)}
      />

      {mode === 'list' ? <TemplatesCard rt={rt} ctx={session.ctx} /> : null}

      {printing ? (
        <PrintPrescription
          prescription={printing.prescription}
          patient={printing.patient}
          prescriberName={printing.prescriberName}
          prescriberNumber={printing.prescriberNumber}
          integrityVerified={printing.integrityVerified}
          site={site}
          onClose={() => setPrinting(null)}
        />
      ) : null}
    </div>
  )
}
