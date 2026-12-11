// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { Patient } from '@kenelafia/domain/entities'
import type { Session } from '@/auth/session'
import type { AppRuntime } from '@/app/runtime'
import { S, fmt } from '@/i18n'
import { completeDelivery, openLabor } from '@/repo/deliveries'
import { PatientDeliveriesPanel } from './PatientDeliveriesPanel'
import { PatientIndex } from '@/repo/patientIndex'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let mother: Patient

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
  db = openDb(`test-deliveries-panel-${dbCounter++}`)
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
      family: 'Keïta',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1998-05-10',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  db.close()
  await db.delete()
})

describe('PatientDeliveriesPanel', () => {
  it('shows empty copy when the woman has no delivery (not a load failure)', async () => {
    render(<PatientDeliveriesPanel rt={makeRt()} session={session} patient={mother} />)
    expect(await screen.findByText(S.delivery.empty)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens labour from the chart and lists it as in-labor', async () => {
    render(<PatientDeliveriesPanel rt={makeRt()} session={session} patient={mother} />)
    await screen.findByText(S.delivery.empty)
    fireEvent.click(screen.getByRole('button', { name: S.delivery.openLabor }))
    expect(screen.getByText(fmt(S.delivery.openLaborFor, { name: 'Keïta Aminata' }))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.delivery.openLabor }))
    await screen.findByText(S.delivery.inLabor)
    expect(screen.queryByText(S.delivery.empty)).toBeNull()
    // A second open would split the board — the button must disappear while she is in labour.
    expect(screen.queryByRole('button', { name: S.delivery.openLabor })).toBeNull()
  })

  it('opens the partogram from an in-labor row', async () => {
    await openLabor(db, repos, { patientId: mother.id }, ctx)
    render(<PatientDeliveriesPanel rt={makeRt()} session={session} patient={mother} />)
    await screen.findByText(S.delivery.inLabor)
    fireEvent.click(screen.getByRole('button', { name: S.delivery.partogram }))
    expect(await screen.findByText(S.delivery.partogramEmpty)).toBeInTheDocument()
  })

  it('completes a labour and offers newborn registration only for a live birth', async () => {
    const labor = await openLabor(db, repos, { patientId: mother.id }, ctx)
    render(<PatientDeliveriesPanel rt={makeRt()} session={session} patient={mother} />)
    await screen.findByText(S.delivery.inLabor)
    fireEvent.click(screen.getByRole('button', { name: S.delivery.complete }))
    fireEvent.click(screen.getByRole('button', { name: S.delivery.complete }))
    await screen.findByText(S.delivery.completed)
    expect(screen.getByRole('button', { name: S.delivery.registerNewborn })).toBeInTheDocument()
    expect(await repos.deliveries.get(labor.id)).toMatchObject({ status: 'completed' })
  })

  it('does not offer a patient chart for a stillbirth', async () => {
    const labor = await openLabor(db, repos, { patientId: mother.id }, ctx)
    await completeDelivery(
      db,
      repos,
      labor.id,
      { births: [{ order: 1, outcome: 'stillbirth-fresh' }] },
      ctx,
    )
    render(<PatientDeliveriesPanel rt={makeRt()} session={session} patient={mother} />)
    await screen.findByText(S.delivery.outcomeStillFresh, { exact: false })
    expect(screen.queryByRole('button', { name: S.delivery.registerNewborn })).toBeNull()
  })

  it('does not look like an empty history when the read fails', async () => {
    await openLabor(db, repos, { patientId: mother.id }, ctx)
    vi.spyOn(repos.deliveries, 'hydrateRows').mockRejectedValue(new Error('disk'))
    render(<PatientDeliveriesPanel rt={makeRt()} session={session} patient={mother} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(S.delivery.empty)).toBeNull()
    expect(screen.queryByText(S.delivery.inLabor)).toBeNull()
  })
})
