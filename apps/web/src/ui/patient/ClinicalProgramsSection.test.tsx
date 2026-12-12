// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import * as runtime from '@/app/runtime'
import type { AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import type { ProgramId } from '@kenelafia/domain/programs'
import { openPregnancy } from '@/repo/pregnancy'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { ClinicalProgramsSection } from './ClinicalProgramsSection'

// Stub: bookable list needs `admin:users` and is unused while the appointment modal stays closed.
vi.mock('@/auth/practitioners', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/auth/practitioners')>()),
  listBookablePractitioners: vi.fn(() => Promise.resolve([])),
}))

/** Pins program start here: CPN enables with an open pregnancy and carries it into the visit. */

let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{ rt: AppRuntime; session: Session; patient: Patient }> {
  const dbName = `kenelafia-programs-panel-test-${counter++}`
  dbNames.push(dbName)
  const rt = await runtime.createRuntime(dbName)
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

const CPN_LABEL = 'Consultation prénatale (CPN)'

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('ClinicalProgramsSection (single entry path for program consultations)', () => {
  it('offers no appointment when the session may not book one (a facility without the agenda)', async () => {
    const { rt, session, patient } = await setup()
    const withAgenda = render(
      <ClinicalProgramsSection rt={rt} session={session} patient={patient} onStartProgram={vi.fn()} />,
    )
    await screen.findByText(CPN_LABEL)
    expect(screen.getAllByRole('button', { name: S.appointment.book }).length).toBeGreaterThan(0)
    withAgenda.unmount()

    const permissionOverrides = { grant: [], revoke: ['appointment:write' as const] }
    const withoutAgenda: Session = {
      ...session,
      permissionOverrides,
      ctx: { ...session.ctx, permissionOverrides },
    }
    render(
      <ClinicalProgramsSection
        rt={rt}
        session={withoutAgenda}
        patient={patient}
        onStartProgram={vi.fn()}
      />,
    )
    await screen.findByText(CPN_LABEL)
    expect(screen.queryByRole('button', { name: S.appointment.book })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: S.encounter.new }).length).toBeGreaterThan(0)
  })

  it('blocks the CPN launcher until a pregnancy exists', async () => {
    const { rt, session, patient } = await setup()
    render(
      <ClinicalProgramsSection rt={rt} session={session} patient={patient} onStartProgram={vi.fn()} />,
    )
    expect(screen.getByRole('status', { name: S.common.loading })).toBeInTheDocument()
    const cpnRow = (await screen.findByText(CPN_LABEL)).closest('tr')
    expect(screen.queryByRole('status', { name: S.common.loading })).not.toBeInTheDocument()
    if (!cpnRow) throw new Error('expected a CPN program row')
    expect(within(cpnRow).getByRole('button', { name: S.encounter.new })).toBeDisabled()
  })

  it('starts the CPN and carries the current pregnancy into it', async () => {
    const { rt, session, patient } = await setup()
    const pregnancy = await openPregnancy(
      rt.db,
      rt.repos,
      patient.id,
      { lmp: '2026-01-01', lmpCertain: true },
      session.ctx,
    )
    const onStartProgram = vi.fn()
    render(
      <ClinicalProgramsSection
        rt={rt}
        session={session}
        patient={patient}
        onStartProgram={onStartProgram}
      />,
    )
    const cpnRow = (await screen.findByText(CPN_LABEL)).closest('tr')
    if (!cpnRow) throw new Error('expected a CPN program row')
    const start = within(cpnRow).getByRole('button', { name: S.encounter.new })
    expect(start).toBeEnabled()

    fireEvent.click(start)
    expect(onStartProgram).toHaveBeenCalledTimes(1)
    expect(onStartProgram).toHaveBeenCalledWith('cpn', expect.objectContaining({ id: pregnancy.id }))
  })

  it('says the programmes failed to load instead of inventing “no programmes”', async () => {
    const { rt, session, patient } = await setup()
    vi.spyOn(runtime, 'loadSite').mockRejectedValueOnce(new Error('disk'))
    render(
      <ClinicalProgramsSection rt={rt} session={session} patient={patient} onStartProgram={vi.fn()} />,
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(S.programs.empty)).not.toBeInTheDocument()
  })
})

describe('ClinicalProgramsSection — only the programmes that apply to the patient', () => {
  const ALL_PROGRAMS: ProgramId[] = [
    'cpn',
    'vitals',
    'general-medicine',
    'malaria',
    'pediatrics',
    'surgery',
  ]

  async function rowsFor(gender: Patient['gender'], birthDate: string): Promise<string[]> {
    const { rt, session } = await setup()
    const site = (await rt.db.singletons.get(SINGLETON.site)) as SiteSingleton
    await rt.db.singletons.put({ ...site, enabledPrograms: ALL_PROGRAMS })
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
    render(
      <ClinicalProgramsSection rt={rt} session={session} patient={patient} onStartProgram={vi.fn()} />,
    )
    await screen.findByText('Consultation générale')
    return screen
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.querySelector('td')?.textContent ?? '')
  }

  it('a 46-year-old man is offered neither antenatal care nor paediatrics', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T09:00:00Z'))
    try {
      expect(await rowsFor('male', '1980-06-30')).toEqual([
        'Constantes vitales',
        'Consultation générale',
        'Paludisme',
        'Consultation chirurgicale',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a newborn boy is offered paediatrics and no antenatal care', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T09:00:00Z'))
    try {
      expect(await rowsFor('male', '2026-10-01')).toEqual([
        'Constantes vitales',
        'Consultation générale',
        'Paludisme',
        'Consultation pédiatrique',
        'Consultation chirurgicale',
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a 30-year-old woman is offered antenatal care and no paediatrics', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-14T09:00:00Z'))
    try {
      expect(await rowsFor('female', '1996-01-01')).toEqual([
        CPN_LABEL,
        'Constantes vitales',
        'Consultation générale',
        'Paludisme',
        'Consultation chirurgicale',
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
