// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { S } from '@/i18n'
import type { Patient, Pregnancy } from '@kenelafia/domain/entities'
import { openPregnancy } from '@/repo/pregnancy'
import { startEncounter } from '@/repo/clinical'
import { PregnancySection } from './PregnancySection'

/**
 * The pregnancy panel owns the pregnancy lifecycle — open/close, LMP correction, the carnet, the
 * care calendar and history. It must not offer a second way to start a consultation: the single
 * entry path for launching a CPN is {@link ClinicalProgramsSection}. These tests pin both halves —
 * the lifecycle stays, the launcher is gone. The negative assertion is the load-bearing one: it goes
 * red the moment a "new consultation" button is wired back into this panel.
 */

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-pregnancy-panel-test-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openRuntimes.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'CSCOM Test',
    codePrefix: 'CSK',
    userName: 'Sage-femme',
    username: 'sagefemme',
    role: 'Midwife',
    password,
  })
  const auth = await authenticate(rt, site, 'sagefemme', password)
  if (!auth?.session.dek) throw new Error('expected unlocked DEK')
  rt.keyProvider.setDek(auth.session.dek)
  rt.readGuard.set({ kind: 'session', ctx: { role: user.role } })
  const patient = await rt.repos.patients.create(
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
  return { rt, session: auth.session, patient }
}

async function openOngoingPregnancy(
  rt: AppRuntime,
  session: Session,
  patient: Patient,
): Promise<Pregnancy> {
  return openPregnancy(
    rt.db,
    rt.repos,
    patient.id,
    { lmp: '2026-01-01', lmpCertain: true, gravida: 2, para: 1 },
    session.ctx,
  )
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('PregnancySection', () => {
  it('lets a clinician OPEN a pregnancy when none is ongoing — the lifecycle entry it uniquely owns', async () => {
    const { rt, session, patient } = await setup()
    render(<PregnancySection rt={rt} session={session} patient={patient} onOpenEncounter={vi.fn()} />)
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    // Retained: opening a pregnancy. ClinicalProgramsSection blocks CPN until one exists and offers
    // no way to open one, so removing this control would strand the whole obstetric pathway.
    expect(await screen.findByRole('button', { name: S.pregnancy.open })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument()
  })

  it('shows the ongoing pregnancy and its carnet, but offers NO way to start a consultation', async () => {
    const { rt, session, patient } = await setup()
    await openOngoingPregnancy(rt, session, patient)
    render(<PregnancySection rt={rt} session={session} patient={patient} onOpenEncounter={vi.fn()} />)

    // Lifecycle preserved: the ongoing pregnancy card with its carnet control.
    expect(await screen.findByText(S.pregnancy.ongoing)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.pregnancy.printCarnet })).toBeInTheDocument()
    // The (empty) visit list is part of the contract: a pregnancy with no CPN yet says so.
    expect(await screen.findByText(S.encounter.none)).toBeInTheDocument()

    // No "Nouvelle consultation" launcher lives here: ClinicalProgramsSection owns opening a visit.
    expect(screen.queryByRole('button', { name: S.encounter.new })).not.toBeInTheDocument()
  })

  it('keeps the résumé strip short — no calendar, carnet print, visits or history', async () => {
    const { rt, session, patient } = await setup()
    await openOngoingPregnancy(rt, session, patient)
    render(
      <PregnancySection
        rt={rt}
        session={session}
        patient={patient}
        depth="summary"
        onOpenEncounter={vi.fn()}
      />,
    )

    expect(await screen.findByText(S.pregnancy.ongoing)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: S.pregnancy.close })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.pregnancy.printCarnet })).not.toBeInTheDocument()
    expect(screen.queryByText(S.encounter.none)).not.toBeInTheDocument()
    expect(screen.queryByText(S.pregnancy.history)).not.toBeInTheDocument()
  })

  it('survives the teardown race: unmount, then close the DB with the mount load still in flight', async () => {
    // Deterministic reproduction: the section's mount load is still reading Dexie when the test
    // environment unmounts and closes the database. `useLoadable` drops a read that settles after
    // unmount, so no `DatabaseClosedError` escapes as an unhandled rejection — which Vitest would
    // otherwise report only at the run level (every test green, the run red). The listener makes
    // the oracle local: `seen` captures exactly what a bare `void load()` would leak. Sabotage: put
    // one back in PregnancySection and this expects a `DatabaseClosedError` here.
    const { rt, session, patient } = await setup()
    await openOngoingPregnancy(rt, session, patient)
    const seen: unknown[] = []
    const listener = (reason: unknown) => {
      seen.push(reason)
    }
    process.on('unhandledRejection', listener)
    try {
      render(<PregnancySection rt={rt} session={session} patient={patient} onOpenEncounter={vi.fn()} />)
      cleanup()
      rt.db.close()
      // Yield event-loop TURNS, not wall-clock time: the pending read's rejection and Node's
      // unhandled-rejection notification each need a tick, and turns are load-independent.
      for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0))
    } finally {
      process.off('unhandledRejection', listener)
    }
    expect(seen).toEqual([])
  })

  it('lists this pregnancy visits read-only — opening one NAVIGATES, it never creates', async () => {
    const { rt, session, patient } = await setup()
    const pregnancy = await openOngoingPregnancy(rt, session, patient)
    await startEncounter(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        pregnancyId: pregnancy.id,
        typeCode: 'CPN1',
        typeLabel: '1re CPN',
        at: '2026-04-01T09:00:00.000Z',
        lmp: '2026-01-01',
      },
      session.ctx,
    )
    const onOpenEncounter = vi.fn()
    render(
      <PregnancySection rt={rt} session={session} patient={patient} onOpenEncounter={onOpenEncounter} />,
    )

    const visit = await screen.findByRole('button', { name: /1re CPN/ })
    // Still no launcher, even with a visit present.
    expect(screen.queryByRole('button', { name: S.encounter.new })).not.toBeInTheDocument()

    fireEvent.click(visit)
    expect(onOpenEncounter).toHaveBeenCalledTimes(1)
    expect(onOpenEncounter.mock.calls[0]?.[0]).toMatchObject({ pregnancyId: pregnancy.id })
  })
})

describe('PregnancySection — "open a pregnancy" only where a pregnancy is possible', () => {
  // Ages are read on 2026-10-14, whatever day the suite runs.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T09:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function renderFor(gender: Patient['gender'], birthDate: string) {
    const { rt, session } = await setup()
    const patient = await rt.repos.patients.create(
      {
        family: 'Traoré',
        given: ['Modibo'],
        gender,
        birthDate,
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      session.ctx,
    )
    render(<PregnancySection rt={rt} session={session} patient={patient} onOpenEncounter={vi.fn()} />)
    // The load has settled once the skeleton is gone.
    await vi.waitFor(() =>
      expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument(),
    )
  }

  it('a man is not offered to open a pregnancy, nor told he has none', async () => {
    await renderFor('male', '1980-06-30')
    expect(screen.queryByRole('button', { name: S.pregnancy.open })).toBeNull()
    expect(screen.queryByText(S.pregnancy.none)).toBeNull()
  })

  it('a newborn girl is not offered it either', async () => {
    await renderFor('female', '2026-10-01')
    expect(screen.queryByRole('button', { name: S.pregnancy.open })).toBeNull()
  })

  it('a woman whose sex is recorded as unknown keeps the offer', async () => {
    await renderFor('unknown', '1996-01-01')
    expect(screen.getByRole('button', { name: S.pregnancy.open })).toBeInTheDocument()
  })
})
