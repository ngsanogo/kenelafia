// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import * as immunizationsRepo from '@/repo/immunizations'
import { recordImmunization, recordImmunizationNotGiven } from '@/repo/immunizations'
import { S } from '@/i18n'
import { PatientImmunizationsPanel } from './PatientImmunizationsPanel'

/**
 * The booklet renders through the SEALED read, and the due list is computed against a fixed `asOf`.
 *
 * The date is INJECTED rather than read from a clock inside the component: a panel whose output
 * depends on the wall clock is a test that passes today and fails in nine months, silently, for a
 * reason nobody connects to this file.
 */

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

/** Born 2026-01-01; the panel is rendered "on" 2026-03-01 unless a test says otherwise. */
const BIRTH = '2026-01-01'
const ASOF = '2026-03-01'

async function setup() {
  const dbName = `kenelafia-immunizations-panel-test-${counter++}`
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
      family: 'Coulibaly',
      given: ['Awa'],
      gender: 'female',
      birthDate: BIRTH,
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    session.ctx,
  )
  return { rt, session, patient }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  for (const name of dbNames.splice(0)) await Dexie.delete(name)
})

describe('PatientImmunizationsPanel', () => {
  it('shows an administered dose with its lot number', async () => {
    const { rt, session, patient } = await setup()
    await recordImmunization(
      rt.db,
      rt.repos,
      { patientId: patient.id, vaccineCode: 'VAC-BCG', doseNumber: 1, lotNumber: 'LOT-42' },
      session.ctx,
    )

    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)

    // Waits on the LOT, not on "BCG": the vaccine name also appears in the DUE list, which renders
    // from the initial empty state — so awaiting it would prove nothing about the hydrated read.
    // The lot number exists only once the booklet has been loaded through the DEK.
    expect(await screen.findByText(/LOT-42/)).toBeInTheDocument()
  })

  it('flags overdue doses for a two-month-old who has received nothing', async () => {
    const { rt, session, patient } = await setup()
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)

    // Birth doses were due on day 0 and nothing has been given: they must read as late.
    const overdue = await screen.findAllByText(S.immunization.overdueBadge)
    expect(overdue.length).toBeGreaterThan(0)
  })

  it('does NOT flag a dose that is not yet due', async () => {
    const { rt, session, patient } = await setup()
    // Rendered on the day of birth: everything is due today, nothing is late.
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={BIRTH} />)

    await screen.findByText(S.immunization.dueTitle)
    expect(screen.queryByText(S.immunization.overdueBadge)).not.toBeInTheDocument()
  })

  it('drops a dose from the due list once it is given', async () => {
    const { rt, session, patient } = await setup()
    await recordImmunization(
      rt.db,
      rt.repos,
      { patientId: patient.id, vaccineCode: 'VAC-BCG', doseNumber: 1, lotNumber: 'LOT-WITNESS' },
      session.ctx,
    )

    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)

    // WITNESS FIRST: the lot only exists after the async load, so its presence proves the due list
    // was recomputed from the loaded booklet — not read off the initial empty state. Asserting the
    // absence directly would also pass against a component that never finished loading at all.
    expect(await screen.findByText(/LOT-WITNESS/)).toBeInTheDocument()
    expect(screen.queryByText('BCG · Naissance')).not.toBeInTheDocument()
  })

  it('a NOT-GIVEN dose also leaves the due list, and says why', async () => {
    // A stock-out is a decision. Re-listing it every day buries the doses that still need giving.
    const { rt, session, patient } = await setup()
    await recordImmunizationNotGiven(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        vaccineCode: 'VAC-BCG',
        doseNumber: 1,
        reason: 'Rupture de stock',
      },
      session.ctx,
    )

    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)

    expect(await screen.findByText(/Rupture de stock/)).toBeInTheDocument()
  })

  /**
   * Pins that loading is not emptiness: on this panel the flash is a clinical claim.
   * `dueImmunizations` is a function of the doses already given, so rendering from `[]` while still
   * reading would show a fully vaccinated child with the whole schedule due, several doses "en
   * retard", and a coverage ratio computed from nothing — something a nurse could act on.
   */
  it('claims nothing about the schedule while the booklet is still being read', async () => {
    const { rt, session, patient } = await setup()
    // A child who has had their BCG. Rendered from `[]`, that dose would show as overdue.
    await recordImmunization(
      rt.db,
      rt.repos,
      { patientId: patient.id, vaccineCode: 'VAC-BCG', doseNumber: 1, lotNumber: 'LOT-WITNESS' },
      session.ctx,
    )

    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)

    // First paint: no due line, no overdue badge, no coverage figure — the panel says "loading".
    expect(screen.queryByText(S.immunization.overdueBadge)).toBeNull()
    expect(screen.queryByText('BCG · Naissance')).toBeNull()
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()

    // WITNESS: the lot only exists after the read, so its arrival proves the panel got there.
    expect(await screen.findByText(/LOT-WITNESS/)).toBeInTheDocument()
  })

  it('says the booklet could not be READ rather than showing it as empty', async () => {
    const { rt, session, patient } = await setup()
    vi.spyOn(immunizationsRepo, 'listPatientImmunizations').mockRejectedValue(new Error('unreadable'))
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)

    expect(await screen.findByRole('alert')).toHaveTextContent(S.common.listLoadFailed)
    await waitFor(() => {
      expect(screen.queryByText(S.immunization.empty)).toBeNull()
    })
    // An unread booklet must not become "every vaccine is due" either.
    expect(screen.queryByText(S.immunization.overdueBadge)).toBeNull()
    vi.restoreAllMocks()
  })

  it('retracts a dose recorded by mistake after confirm: it stays on the booklet, marked', async () => {
    const { rt, session, patient } = await setup()
    await recordImmunization(
      rt.db,
      rt.repos,
      { patientId: patient.id, vaccineCode: 'VAC-BCG', administeredAt: '2026-01-02' },
      session.ctx,
    )
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)
    fireEvent.click(await screen.findByRole('button', { name: S.immunization.markError }))
    expect(await screen.findByText(new RegExp(S.immunization.errorBadge))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.immunization.markError })).toBeNull()
    const [dose] = await immunizationsRepo.listPatientImmunizations(rt.db, rt.repos, patient.id)
    expect(dose.status).toBe('entered-in-error')
    confirm.mockRestore()
  })

  it('leaves the dose untouched when the correction is not confirmed', async () => {
    const { rt, session, patient } = await setup()
    await recordImmunization(
      rt.db,
      rt.repos,
      { patientId: patient.id, vaccineCode: 'VAC-BCG', administeredAt: '2026-01-02' },
      session.ctx,
    )
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)
    fireEvent.click(await screen.findByRole('button', { name: S.immunization.markError }))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    const [dose] = await immunizationsRepo.listPatientImmunizations(rt.db, rt.repos, patient.id)
    expect(dose.status).not.toBe('entered-in-error')
    confirm.mockRestore()
  })

  it('records the dose number typed, and nothing while it cannot be read', async () => {
    const { rt, session, patient } = await setup()
    render(<PatientImmunizationsPanel rt={rt} session={session} patient={patient} asOf={ASOF} />)
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(S.immunization.addBtn) }))
    fireEvent.change(screen.getByLabelText(S.immunization.vaccineLabel), {
      target: { value: 'VAC-BCG' },
    })
    const dose = screen.getByLabelText(S.immunization.doseNumberLabel)
    fireEvent.change(dose, { target: { value: 'deux' } })
    fireEvent.blur(dose)
    fireEvent.click(screen.getByRole('button', { name: S.immunization.saveBtn }))
    expect(dose).toBeInvalid()
    expect(await immunizationsRepo.listPatientImmunizations(rt.db, rt.repos, patient.id)).toEqual([])

    fireEvent.change(dose, { target: { value: '2' } })
    fireEvent.blur(dose)
    fireEvent.click(screen.getByRole('button', { name: S.immunization.saveBtn }))
    await waitFor(async () => {
      const [given] = await immunizationsRepo.listPatientImmunizations(rt.db, rt.repos, patient.id)
      expect(given).toMatchObject({ vaccineCode: 'VAC-BCG', doseNumber: 2 })
    })
  })

  it('hides the record button from a role without clinical:write', async () => {
    const { rt, session, patient } = await setup()
    const cashier: Session = { ...session, user: { ...session.user, role: 'Cashier' } }

    render(<PatientImmunizationsPanel rt={rt} session={cashier} patient={patient} asOf={ASOF} />)

    await screen.findByText(S.immunization.dueTitle)
    expect(
      screen.queryByRole('button', { name: new RegExp(S.immunization.addBtn) }),
    ).not.toBeInTheDocument()
  })
})

describe('PatientImmunizationsPanel — an adult', () => {
  it('says the child calendar no longer applies, with no dose due or late', async () => {
    const { rt, session, patient } = await setup()
    const adult = await rt.repos.patients.update(patient.id, { birthDate: '1980-06-30' }, session.ctx)

    render(<PatientImmunizationsPanel rt={rt} session={session} patient={adult} asOf="2026-10-14" />)

    expect(
      await screen.findByText('Le calendrier vaccinal de l’enfant ne s’applique plus à cet âge.'),
    ).toBeInTheDocument()
    expect(screen.getByText(S.immunization.dueNone)).toBeInTheDocument()
    expect(screen.queryByText(S.immunization.overdueBadge)).not.toBeInTheDocument()
    expect(screen.queryByText(/dose\(s\) sur/)).not.toBeInTheDocument()
  })
})
