// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { S } from '@/i18n'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { Patient } from '@kenelafia/domain/entities'
import { openLabor } from '@/repo/deliveries'
import { PatientDetail } from './PatientDetail'

/**
 * Module isolation in the patient record. RBAC and module activation are orthogonal: a tab that
 * belongs to a module must render only when the module is enabled for the site and the reader holds
 * the entity's permission. Both must hold — neither alone.
 *
 * PatientDetail receives `site` as a prop, so one enrolled runtime is rendered under several site
 * shapes; the DEK, read guard and patient are shared. `Physician` holds `clinical:read`, the
 * permission that governs both `ImagingOrder` and `Prescription` (ENTITY_READ_PERMISSION), so any
 * tab that is absent below is absent because of the module flag, not the permission.
 */

const dbNames: string[] = []
let rt: AppRuntime
let session: Session
let patient: Patient
let baseSite: SiteSingleton

function renderDetail(site: SiteSingleton, patientId = patient.id) {
  render(
    <PatientDetail
      rt={rt}
      session={session}
      site={site}
      patientId={patientId}
      onEdit={() => {}}
      onBack={() => {}}
      onOpenPatient={() => {}}
      onStartAppointment={() => {}}
      onStartProgram={() => {}}
      onOpenEncounter={() => {}}
    />,
  )
}

beforeAll(async () => {
  const dbName = `kenelafia-patientdetail-moduletabs-${Date.now()}`
  dbNames.push(dbName)
  rt = await createRuntime(dbName)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Docteur Traoré',
    username: 'docteur',
    role: 'Physician',
    password,
  })
  const auth = await authenticate(rt, site, 'docteur', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  session = auth.session
  baseSite = site
  patient = await rt.repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1996-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    auth.session.ctx,
  )
})

afterEach(async () => {
  // PatientDetail fires several best-effort reads on mount (appointments, pregnancy, allergies,
  // billing badge) and one access-log WRITE. Let them drain before the shared db is torn down in
  // afterAll — otherwise closing it rejects the in-flight operations as DatabaseClosedError, which
  // fails the run even though every assertion passed.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  cleanup()
})

afterAll(async () => {
  rt.db.close()
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('PatientDetail module-owned tabs (§5bis, #339)', () => {
  it('shows a chart skeleton, not a bare line, while the record is still unread', async () => {
    renderDetail(baseSite)
    // First paint is the placeholder: no tab strip yet, so a clinician never reads an empty chart.
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: S.patient.tabSummary })).toBeNull()
    await screen.findByRole('tab', { name: S.patient.tabSummary })
  })

  it('shows the visit launcher on the summary and scrolls to it from the header', async () => {
    render(
      <PatientDetail
        rt={rt}
        session={session}
        site={baseSite}
        patientId={patient.id}
        onEdit={() => {}}
        onBack={() => {}}
        onOpenPatient={() => {}}
        onStartAppointment={() => {}}
        onStartProgram={() => {}}
        onOpenEncounter={() => {}}
        clinical={() => <p>Lanceur de consultation</p>}
      />,
    )
    expect(await screen.findByText('Lanceur de consultation')).toBeInTheDocument()
    expect(document.getElementById('patient-visit-launcher')).not.toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: S.encounter.start }))
    expect(screen.getByText('Lanceur de consultation')).toBeInTheDocument()
  })

  it('keeps the slower clinical lists on Dossier, not on Résumé', async () => {
    renderDetail(baseSite)
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    expect(screen.getByRole('tab', { name: S.patient.tabClinical })).toBeInTheDocument()
    // Résumé is selected: history/problems titles belong to Dossier.
    expect(screen.queryByText(S.patient.problemsTitle)).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: S.patient.tabClinical }))
    expect(await screen.findByText(S.patient.problemsTitle)).toBeInTheDocument()
  })

  it('keeps Prescriptions and shows no lab or stay tab', async () => {
    renderDetail(baseSite)
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    expect(screen.queryByRole('tab', { name: /Labo|Séjours|Stays|Lab/i })).toBeNull()
    expect(screen.getByRole('tab', { name: S.patient.tabPrescriptions })).toBeInTheDocument()
  })

  it('keeps the Prescriptions tab when an override tries to turn prescription off (core)', async () => {
    // Prescription is consultation core — a false override must not hide the tab.
    renderDetail({ ...baseSite, moduleFlags: { prescription: false } })
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    expect(screen.getByRole('tab', { name: S.patient.tabPrescriptions })).toBeInTheDocument()
  })

  it('puts the visit ahead of the folder, and keeps the papers inside Documents', async () => {
    renderDetail(baseSite)
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    const labels = screen.getAllByRole('tab').map((tab) => tab.textContent ?? '')
    const at = (label: string) => labels.findIndex((text) => text.startsWith(label))
    expect(at(S.patient.tabClinical)).toBeGreaterThan(at(S.patient.tabSummary))
    expect(at(S.patient.tabClinical)).toBeLessThan(at(S.patient.tabPrescriptions))
    expect(at(S.patient.tabPrescriptions)).toBeGreaterThanOrEqual(0)
    expect(at(S.patient.tabPrescriptions)).toBeLessThan(at(S.patient.tabIdentity))
    expect(at(S.patient.tabDocuments)).toBeGreaterThan(at(S.patient.tabIdentity))
    // Reports and certificates are not competing tabs on the main strip.
    expect(screen.queryByRole('tab', { name: S.patient.tabReports })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: S.patient.tabDocuments }))
    expect(screen.getByRole('tab', { name: S.patient.tabReports })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: S.patient.tabCertificates })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: S.patient.tabAttachments })).toBeInTheDocument()
  })

  it('hides Accouchement on a male chart with no obstetric record', async () => {
    const man = await rt.repos.patients.create(
      {
        family: 'Keïta',
        given: ['Moussa'],
        gender: 'male',
        birthDate: '1990-04-04',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    renderDetail(baseSite, man.id)
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    expect(screen.queryByRole('tab', { name: S.patient.tabDelivery })).toBeNull()
  })

  it('shows Accouchement when a male chart already holds a delivery', async () => {
    const man = await rt.repos.patients.create(
      {
        family: 'Keïta',
        given: ['Sidi'],
        gender: 'male',
        birthDate: '1988-04-04',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    await openLabor(rt.db, rt.repos, { patientId: man.id }, session.ctx)
    renderDetail(baseSite, man.id)
    expect(await screen.findByRole('tab', { name: S.patient.tabDelivery })).toBeInTheDocument()
  })

  it('shows the Delivery tab on a practice site (core patients module)', async () => {
    // Delivery is ENTITY_KIND_MODULE patients — a rural maternity / cabinet that attends births
    // must see the tab with no optional module entitled.
    renderDetail(baseSite)
    await screen.findByRole('tab', { name: S.patient.tabSummary })
    expect(screen.getByRole('tab', { name: S.patient.tabDelivery })).toBeInTheDocument()
  })
})
