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
import { openLabor } from '@/repo/deliveries'
import { listPartogramObservations, recordPartogramEntry } from '@/repo/partogram'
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
