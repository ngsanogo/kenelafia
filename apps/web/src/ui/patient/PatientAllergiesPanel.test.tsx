// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { recordAllergy, resolveAllergy } from '@/repo/allergies'
import { S } from '@/i18n'
import { PatientAllergiesPanel } from './PatientAllergiesPanel'

/**
 * The panel renders what the chart actually holds — through the sealed read.
 *
 * `allergenLabel` and `category` live inside the encrypted envelope; a raw Dexie row carries
 * neither, so these tests drive the real hydration path, catching a row read back without its label.
 */

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup() {
  const dbName = `kenelafia-allergies-panel-test-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openRuntimes.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Dr Test',
    username: 'dtest',
    role: 'ItAdmin',
    password,
  })
  const auth = await authenticate(rt, site, 'dtest', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  const session: Session = auth.session
  // Enrolling does not open the record: the runtime stays in `SIGN_IN_SCOPE` until a session is
  // declared, and every read below would be refused. Signing in is what the screen does in
  // production, so the test does it too rather than widening the guard.
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patient = await rt.repos.patients.create(
    {
      family: 'Diallo',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    session.ctx,
  )
  return { rt, session, patientId: patient.id }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  for (const name of dbNames.splice(0)) await Dexie.delete(name)
})

describe('PatientAllergiesPanel — renders recorded allergies through the sealed read', () => {
  it('shows an active allergy with its label and category', async () => {
    const { rt, session, patientId } = await setup()
    await recordAllergy(rt.db, rt.repos, { patientId, allergenCode: 'PENICILLINE' }, session.ctx)

    render(<PatientAllergiesPanel rt={rt} session={session} patientId={patientId} />)

    // Both fields are sealed at rest — seeing them proves the panel hydrated the row, not read it raw.
    expect(await screen.findByText(/Pénicilline/)).toBeInTheDocument()
    expect(screen.getByText(S.allergy.categoryMedication)).toBeInTheDocument()
  })

  it('keeps a resolved allergy visible as history, struck through', async () => {
    const { rt, session, patientId } = await setup()
    const recorded = await recordAllergy(
      rt.db,
      rt.repos,
      { patientId, allergenCode: 'CODEINE' },
      session.ctx,
    )
    await resolveAllergy(rt.db, rt.repos, recorded.id, session.ctx)

    render(<PatientAllergiesPanel rt={rt} session={session} patientId={patientId} />)

    const label = await screen.findByText(/Codéine/)
    expect(label).toBeInTheDocument()
    // Inactive rows are struck through — the visual the component reserves for history.
    expect(label).toHaveClass('line-through')
  })

  it('asks for an optional reason and stores it on resolve', async () => {
    const { rt, session, patientId } = await setup()
    await recordAllergy(rt.db, rt.repos, { patientId, allergenCode: 'PENICILLINE' }, session.ctx)

    render(<PatientAllergiesPanel rt={rt} session={session} patientId={patientId} />)
    expect(await screen.findByText(/Pénicilline/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.allergy.resolveBtn }))
    const reason = await screen.findByLabelText(S.allergy.resolveReasonLabel)
    fireEvent.change(reason, { target: { value: 'Test cutané négatif' } })
    fireEvent.click(screen.getByRole('button', { name: S.allergy.resolveConfirmBtn }))

    await waitFor(() => {
      expect(screen.getByText(/Motif : Test cutané négatif/)).toBeInTheDocument()
    })
    const label = screen.getByText(/Pénicilline/)
    expect(label).toHaveClass('line-through')
  })

  it('says so when the allergy chosen is already active, and adds no second line', async () => {
    const { rt, session, patientId } = await setup()
    await recordAllergy(rt.db, rt.repos, { patientId, allergenCode: 'PENICILLINE' }, session.ctx)

    render(<PatientAllergiesPanel rt={rt} session={session} patientId={patientId} />)
    expect(await screen.findByText(/Pénicilline/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: S.allergy.addBtn }))
    fireEvent.change(screen.getByLabelText(S.allergy.allergenLabel), {
      target: { value: 'Pénicilline' },
    })
    fireEvent.click(await screen.findByRole('button', { name: /Pénicilline/ }))
    fireEvent.click(screen.getByRole('button', { name: S.allergy.saveBtn }))

    expect(await screen.findByRole('alert')).toHaveTextContent(S.allergy.alreadyActive)
    // The line already there, and none added: the search field holds the name as a value, not text.
    expect(screen.getAllByText(/Pénicilline/)).toHaveLength(1)
  })
})
