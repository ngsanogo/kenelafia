// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { Delivery, Patient } from '@kenelafia/domain/entities'
import type { Session } from '@/auth/session'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import { completeDelivery, openLabor } from '@/repo/deliveries'
import { listPartogramObservations, recordPartogramEntry } from '@/repo/partogram'
import * as partogramRepo from '@/repo/partogram'
import { PatientIndex } from '@/repo/patientIndex'
import { PartogramPanel } from './PartogramPanel'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let mother: Patient
let labor: Delivery

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const session = { user: { id: ctx.userId, role: ctx.role }, ctx } as unknown as Session

function makeRt(): AppRuntime {
  const index = new PatientIndex()
  index.replaceAll([mother])
  return { db, repos, patientIndex: index } as unknown as AppRuntime
}

beforeEach(async () => {
  db = openDb(`test-partogram-panel-${dbCounter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Maternité',
    codePrefix: 'MAT',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  })
  mother = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Mariam'],
      gender: 'female',
      birthDate: '1996-08-12',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  labor = await openLabor(db, repos, { patientId: mother.id }, ctx)
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  db.close()
  await db.delete()
})

describe('PartogramPanel', () => {
  it('records a partogram moment and shows it in the chronological table', async () => {
    render(
      <PartogramPanel
        rt={makeRt()}
        session={session}
        delivery={labor}
        patientName="Traoré Mariam"
        onBack={vi.fn()}
      />,
    )

    expect(await screen.findByText(S.delivery.partogramEmpty)).toBeInTheDocument()

    // Coded concept — SelectField is keyboard-driven; NumberField's RAC input is harder to poke
    // in jsdom and would test the primitive rather than the partogram path.
    fireEvent.click(screen.getByLabelText('Liquide amniotique'))
    fireEvent.click(await screen.findByRole('option', { name: 'Clair' }))

    fireEvent.click(screen.getByRole('button', { name: S.delivery.partogramAdd }))

    expect(await screen.findByText(S.delivery.partogramSaved)).toBeInTheDocument()
    expect(screen.queryByText(S.delivery.partogramEmpty)).toBeNull()

    const table = screen.getByRole('table')
    expect(within(table).getByText('Clair')).toBeInTheDocument()

    const updated = await repos.deliveries.get(labor.id)
    if (!updated) throw new Error('expected delivery after partogram write')
    const stored = await listPartogramObservations(db, repos, updated)
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({ conceptCode: 'liquide-amniotique', value: 'CLAIR' })
  })

  it('shows elapsed time since labour onset on each measurement row', async () => {
    labor = await repos.deliveries.update(labor.id, { laborOnsetAt: '2026-07-04T08:00:00' }, ctx)
    await recordPartogramEntry(
      db,
      repos,
      {
        deliveryId: labor.id,
        effectiveDateTime: '2026-07-04T10:30:00',
        values: [{ conceptCode: 'liquide-amniotique', value: 'CLAIR' }],
      },
      ctx,
    )
    labor = (await repos.deliveries.get(labor.id))!
    render(
      <PartogramPanel
        rt={makeRt()}
        session={session}
        delivery={labor}
        patientName="Traoré Mariam"
        onBack={vi.fn()}
      />,
    )
    const table = await screen.findByRole('table')
    expect(within(table).getByText('2 h 30 min')).toBeInTheDocument()
  })

  async function show() {
    render(
      <PartogramPanel
        rt={makeRt()}
        session={session}
        delivery={labor}
        patientName="Traoré Mariam"
        onBack={vi.fn()}
      />,
    )
    await screen.findByText(S.delivery.partogramEmpty)
  }
  function type(name: RegExp, value: string) {
    const field = screen.getByRole('textbox', { name })
    fireEvent.change(field, { target: { value } })
    fireEvent.blur(field)
  }
  const add = () => fireEvent.click(screen.getByRole('button', { name: S.delivery.partogramAdd }))
  async function recorded() {
    const current = (await repos.deliveries.get(labor.id))!
    return (await listPartogramObservations(db, repos, current)).map((o) => [
      o.effectiveDateTime,
      o.value,
    ])
  }

  it('files a measure at the time it is recorded, however long the screen stayed open', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-04T10:00:20') })
    await show()
    type(/Dilatation/, '4')
    add()
    expect(await screen.findByText(S.delivery.partogramSaved)).toBeInTheDocument()

    vi.setSystemTime(new Date('2026-07-04T11:00:20'))
    type(/Dilatation/, '6')
    add()
    await vi.waitFor(async () => {
      expect(await recorded()).toEqual([
        ['2026-07-04T10:00:00', 4],
        ['2026-07-04T11:00:00', 6],
      ])
    })
  })

  it('keeps the time that was typed, and refuses one that has not come', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-04T10:00:20') })
    await show()
    type(/Dilatation/, '4')
    const when = screen.getByLabelText(new RegExp(S.delivery.partogramWhen))
    fireEvent.change(when, { target: { value: '2026-07-04T10:01' } })
    add()
    expect(await screen.findByText(/ne peut pas dépasser/)).toBeInTheDocument()
    expect(await recorded()).toEqual([])

    fireEvent.change(when, { target: { value: '2026-07-04T09:15' } })
    add()
    await vi.waitFor(async () => expect(await recorded()).toEqual([['2026-07-04T09:15:00', 4]]))
  })

  it.each([
    [/Dilatation/, '11'],
    [/Descente/, '6'],
    [/Contractions par/, '-3'],
  ])('refuses what the scale of %s does not have', async (name, value) => {
    await show()
    type(name, value)
    add()
    expect(screen.getByRole('textbox', { name })).toBeInvalid()
    expect(await recorded()).toEqual([])
  })

  it('records nothing on a confirmation while a measure it could not read is on screen', async () => {
    // A form's submit is stopped by the browser while a field is invalid; the confirmation that
    // follows a plausibility question is a button outside that path.
    await show()
    type(/Rythme cardiaque/, '14')
    add()
    expect(await screen.findByText(S.encounter.plausibilityConfirm)).toBeInTheDocument()
    type(/Dilatation/, '4,5')
    const write = vi.spyOn(partogramRepo, 'recordPartogramEntry')
    fireEvent.click(screen.getByRole('button', { name: S.common.confirm }))
    expect(write).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: /Dilatation/ })).toBeInvalid()
    expect(screen.getByRole('textbox', { name: /Dilatation/ })).toHaveFocus()
  })

  it('withdraws a recording entered by mistake, once confirmed', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await show()
    type(/Dilatation/, '9')
    type(/Rythme cardiaque/, '140')
    add()
    const withdraw = await screen.findByRole('button', { name: /Retirer la mesure/ })

    fireEvent.click(withdraw)
    expect(ask).toHaveBeenCalledWith(expect.stringMatching(/Dilatation 9 cm, RCF 140 bpm/))
    expect(await recorded()).toHaveLength(2)

    ask.mockReturnValue(true)
    fireEvent.click(withdraw)
    expect(await screen.findByText(S.delivery.partogramWithdrawn)).toBeInTheDocument()
    expect(await recorded()).toEqual([])
    expect(screen.getByText(S.delivery.partogramEmpty)).toBeInTheDocument()
  })

  it('offers no withdrawal once the labour is closed', async () => {
    const { delivery } = await recordPartogramEntry(
      db,
      repos,
      { deliveryId: labor.id, values: [{ conceptCode: 'dilatation-cervicale', value: 9 }] },
      ctx,
    )
    labor = await completeDelivery(
      db,
      repos,
      delivery.id,
      { births: [{ order: 1, outcome: 'live-birth' }] },
      ctx,
    )
    render(
      <PartogramPanel
        rt={makeRt()}
        session={session}
        delivery={labor}
        patientName="Traoré Mariam"
        onBack={vi.fn()}
      />,
    )
    expect(await screen.findByText('9 cm')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Retirer la mesure/ })).toBeNull()
  })

  it('asks before recording a fetal heart rate with a digit missing', async () => {
    await show()
    type(/Rythme cardiaque/, '14')
    expect(screen.getByText(/50–240/)).toBeInTheDocument()
    add()
    expect(await screen.findByText(S.encounter.plausibilityConfirm)).toBeInTheDocument()
    expect(await recorded()).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: S.common.confirm }))
    await vi.waitFor(async () => expect((await recorded()).map(([, v]) => v)).toEqual([14]))
  })

  it('refuses to save when every field is empty', async () => {
    render(
      <PartogramPanel
        rt={makeRt()}
        session={session}
        delivery={labor}
        patientName="Traoré Mariam"
        onBack={vi.fn()}
      />,
    )
    await screen.findByText(S.delivery.partogramEmpty)
    fireEvent.click(screen.getByRole('button', { name: S.delivery.partogramAdd }))
    expect(await screen.findByRole('alert')).toHaveTextContent(S.delivery.partogramNeedValue)
  })
})
