// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import * as proceduresRepo from '@/repo/procedures'
import { recordProcedure } from '@/repo/procedures'
import { S } from '@/i18n'
import { PatientProceduresPanel } from './PatientProceduresPanel'

/**
 * The panel renders acts through the SEALED read.
 *
 * `label` and `category` live inside the encrypted envelope; a raw Dexie row carries neither. These
 * tests drive the real hydration path, so a panel reading rows raw — the failure mode that once
 * shipped the allergies panel blank — goes red here.
 */

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup() {
  const dbName = `kenelafia-procedures-panel-test-${counter++}`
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
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patient = await rt.repos.patients.create(
    {
      family: 'Traoré',
      given: ['Fatoumata'],
      gender: 'female',
      birthDate: '1992-03-04',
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

describe('PatientProceduresPanel', () => {
  it('shows a recorded act with its frozen label and category', async () => {
    const { rt, session, patientId } = await setup()
    await recordProcedure(rt.db, rt.repos, { patientId, code: 'ACT-SUTURE' }, session.ctx)

    render(<PatientProceduresPanel rt={rt} session={session} patientId={patientId} />)

    // Both are sealed at rest — seeing them proves the panel hydrated the row rather than reading it raw.
    expect(await screen.findByText('Suture de plaie')).toBeInTheDocument()
    expect(screen.getByText(new RegExp(S.procedures.categoryMinorSurgery))).toBeInTheDocument()
  })

  it('shows the empty state when the patient has no act', async () => {
    const { rt, session, patientId } = await setup()
    render(<PatientProceduresPanel rt={rt} session={session} patientId={patientId} />)
    expect(await screen.findByText(S.procedures.empty)).toBeInTheDocument()
  })

  /**
   * Pins that loading is not emptiness: `S.procedures.empty` is a statement about the patient's
   * chart, not about the read, so it must wait for `items` to settle (`null` while reading, the
   * shared `QueueBody` skeleton, and the empty copy only once the read resolves).
   */
  it('shows a skeleton, not the empty copy, while the chart is still being read', async () => {
    const { rt, session, patientId } = await setup()
    render(<PatientProceduresPanel rt={rt} session={session} patientId={patientId} />)

    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    expect(screen.queryByText(S.procedures.empty)).toBeNull()
    // …and it does resolve, so the skeleton is a phase and not a dead end.
    expect(await screen.findByText(S.procedures.empty)).toBeInTheDocument()
  })

  it('says the read FAILED rather than showing an empty chart', async () => {
    const { rt, session, patientId } = await setup()
    vi.spyOn(proceduresRepo, 'listPatientProcedures').mockRejectedValue(new Error('unreadable'))
    render(<PatientProceduresPanel rt={rt} session={session} patientId={patientId} />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(S.common.listLoadFailed)
    // The whole point: a failure must never be spelled like "this patient has had no procedure".
    await waitFor(() => {
      expect(screen.queryByText(S.procedures.empty)).toBeNull()
    })
    vi.restoreAllMocks()
  })

  it('hides the record button from a role without clinical:write', async () => {
    const { rt, session, patientId } = await setup()
    // `sessionCan` reads `session.user.role` — overriding `ctx.role` would prove nothing.
    const cashier: Session = { ...session, user: { ...session.user, role: 'Cashier' } }

    render(<PatientProceduresPanel rt={rt} session={cashier} patientId={patientId} />)

    expect(await screen.findByText(S.procedures.empty)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: new RegExp(S.procedures.addBtn) }),
    ).not.toBeInTheDocument()
  })
})
