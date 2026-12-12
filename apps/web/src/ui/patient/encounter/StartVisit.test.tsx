// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from '@/app/runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate, type Session } from '@/auth/session'
import { finishEncounter, startEncounter } from '@/repo/clinical'
import { openPregnancy } from '@/repo/pregnancy'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { CPN_FORM } from '@/clinical/cpnForm'
import type { Patient, Pregnancy } from '@kenelafia/domain/entities'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { VisitForm } from './VisitForm'
import { StartVisit } from './StartVisit'

vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

/** CPN setup proposes the next rank from finished visits, and pre-fills G/P from the pregnancy. */
let openRuntimes: AppRuntime[] = []
const dbNames: string[] = []
let counter = 0

async function setup(): Promise<{
  rt: AppRuntime
  session: Session
  patient: Patient
  pregnancy: Pregnancy
}> {
  const dbName = `kenelafia-start-visit-${counter++}`
  dbNames.push(dbName)
  const rt = await createRuntime(dbName)
  openRuntimes.push(rt)
  const password = 'SecurePass2024!'
  const { site, user } = await enroll(rt, {
    siteName: 'Cabinet',
    codePrefix: 'CAB',
    userName: 'Fatoumata',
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
      given: ['Fatoumata'],
      gender: 'female',
      birthDate: '1998-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    auth.session.ctx,
  )
  const pregnancy = await openPregnancy(
    rt.db,
    rt.repos,
    patient.id,
    { lmp: '2026-02-10', lmpCertain: true, gravida: 3, para: 2 },
    auth.session.ctx,
  )
  return { rt, session: auth.session, patient, pregnancy }
}

afterEach(async () => {
  cleanup()
  for (const rt of openRuntimes) rt.db.close()
  openRuntimes = []
  await Promise.all(dbNames.splice(0).map((n) => Dexie.delete(n)))
})

describe('CPN — what the record already knows', () => {
  it('proposes the rank after the visits already done in this pregnancy', async () => {
    const { rt, session, patient, pregnancy } = await setup()
    for (const [code, at] of [
      ['CPN1', '2026-04-20'],
      ['CPN2', '2026-08-10'],
    ] as const) {
      const visit = await startEncounter(
        rt.db,
        rt.repos,
        { patientId: patient.id, pregnancyId: pregnancy.id, typeCode: code, typeLabel: code, at },
        session.ctx,
      )
      await finishEncounter(rt.db, rt.repos, visit.id, `${at}T11:00:00.000Z`, session.ctx)
    }
    render(
      <StartVisit
        rt={rt}
        session={session}
        patient={patient}
        pregnancy={pregnancy}
        programId="cpn"
        formDef={CPN_FORM}
        onStarted={() => {}}
        onBack={() => {}}
      />,
    )
    expect(await screen.findByRole('radio', { name: /3e CPN/, checked: true })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /1re CPN/ })).not.toBeChecked()
  })

  it('starts no visit dated after today', async () => {
    const { rt, session, patient } = await setup()
    const onStarted = vi.fn()
    render(
      <StartVisit
        rt={rt}
        session={session}
        patient={patient}
        programId="general-medicine"
        formDef={CPN_FORM}
        onStarted={onStarted}
        onBack={() => {}}
      />,
    )
    const day = screen.getByLabelText(new RegExp(`^${S.encounter.visitDate}`))
    const today = (day as HTMLInputElement).value
    fireEvent.change(day, { target: { value: '2999-01-01' } })
    fireEvent.click(screen.getByRole('button', { name: S.encounter.start }))
    expect(
      await screen.findByText(fmt(S.validation.dateTooLate, { date: formatRecordedDate(today) })),
    ).toBeInTheDocument()
    expect(await rt.db.encounters.count()).toBe(0)

    fireEvent.change(day, { target: { value: today } })
    fireEvent.click(screen.getByRole('button', { name: S.encounter.start }))
    await waitFor(() => expect(onStarted).toHaveBeenCalledOnce())
  })

  it('the first CPN shows the gravidity and parity given when the pregnancy was opened', async () => {
    const { rt, session, patient, pregnancy } = await setup()
    const visit = await startEncounter(
      rt.db,
      rt.repos,
      {
        patientId: patient.id,
        pregnancyId: pregnancy.id,
        typeCode: 'CPN1',
        typeLabel: 'CPN 1',
        at: '2026-04-20',
      },
      session.ctx,
    )
    const form: FormDefinition = {
      code: 'test-gp',
      version: '1.0.0',
      title: 'CPN',
      items: [
        {
          linkId: 'g',
          type: 'group',
          text: 'Antécédents',
          items: [
            { linkId: 'gestite', type: 'field', conceptCode: 'gestite' },
            { linkId: 'parite', type: 'field', conceptCode: 'parite' },
          ],
        },
      ],
    }
    render(
      <VisitForm
        rt={rt}
        session={session}
        patient={patient}
        pregnancy={pregnancy}
        encounter={visit}
        formDef={form}
        programId="cpn"
        onBack={() => {}}
        onDone={() => {}}
      />,
    )
    expect(await screen.findByRole('textbox', { name: /Gestité/ })).toHaveValue('3')
    expect(screen.getByRole('textbox', { name: /Parité/ })).toHaveValue('2')
  })
})
