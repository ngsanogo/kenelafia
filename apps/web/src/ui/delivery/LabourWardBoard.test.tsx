// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, formatDisplayReadableId } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { Patient } from '@kenelafia/domain/entities'
import type { Session } from '@/auth/session'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import { openLabor } from '@/repo/deliveries'
import { PatientIndex } from '@/repo/patientIndex'
import { patientAgeLine } from '@/ui/patient/patientLabels'
import { LabourWardBoard } from './LabourWardBoard'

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
  db = openDb(`test-labour-ward-${dbCounter++}`)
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
      family: 'Diallo',
      given: ['Fatoumata'],
      gender: 'female',
      birthDate: '1995-03-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
})

afterEach(async () => {
  cleanup()
  vi.useRealTimers()
  db.close()
  await db.delete()
})

describe('LabourWardBoard', () => {
  it('shows empty copy while nobody is in labour (not a load failure)', async () => {
    render(<LabourWardBoard rt={makeRt()} session={session} onOpenPatient={vi.fn()} onBack={vi.fn()} />)
    expect(await screen.findByText(S.delivery.wardEmpty)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows elapsed labour time on the ward row', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-04T14:00:00'))
    await openLabor(db, repos, { patientId: mother.id, laborOnsetAt: '2026-07-04T11:20:00' }, ctx)
    render(<LabourWardBoard rt={makeRt()} session={session} onOpenPatient={vi.fn()} onBack={vi.fn()} />)
    await screen.findByText('Diallo Fatoumata')
    expect(screen.getByText('2 h 40 min')).toBeInTheDocument()
  })

  it('lists a woman in labour and opens her chart from the row', async () => {
    await openLabor(db, repos, { patientId: mother.id }, ctx)
    const onOpen = vi.fn()
    render(<LabourWardBoard rt={makeRt()} session={session} onOpenPatient={onOpen} onBack={vi.fn()} />)
    const name = await screen.findByText('Diallo Fatoumata')
    expect(screen.queryByText(S.delivery.wardEmpty)).toBeNull()
    fireEvent.click(name)
    expect(onOpen).toHaveBeenCalledWith(mother.id)
  })

  /** A newborn shares her mother's name: the search showed names only, and either could be picked. */
  it('tells a mother from her newborn when searching for the woman in labour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-04T14:00:00'))
    const newborn = await repos.patients.create(
      {
        family: 'Diallo',
        given: ['Fatoumata'],
        gender: 'female',
        birthDate: '2026-07-01',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        motherId: mother.id,
      },
      ctx,
    )
    const index = new PatientIndex()
    index.replaceAll([mother, newborn])
    const rt = { db, repos, patientIndex: index } as unknown as AppRuntime
    render(<LabourWardBoard rt={rt} session={session} onOpenPatient={vi.fn()} onBack={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: S.delivery.openLabor }))
    fireEvent.change(screen.getByRole('searchbox', { name: S.delivery.searchPatient }), {
      target: { value: 'Diallo' },
    })

    expect(screen.getAllByRole('button', { name: /^Diallo Fatoumata/ })).toHaveLength(2)
    for (const p of [mother, newborn]) {
      const identity = `${patientAgeLine(p)}, ${formatDisplayReadableId(p.readableId, p.provisionalIdentity)}`
      expect(screen.getByRole('button', { name: (name) => name.endsWith(identity) })).toBeInTheDocument()
    }
  })

  it('offers the partogram from the ward row', async () => {
    await openLabor(db, repos, { patientId: mother.id }, ctx)
    render(<LabourWardBoard rt={makeRt()} session={session} onOpenPatient={vi.fn()} onBack={vi.fn()} />)
    await screen.findByText('Diallo Fatoumata')
    fireEvent.click(screen.getByRole('button', { name: S.delivery.partogram }))
    expect(await screen.findByText(S.delivery.partogramEmpty)).toBeInTheDocument()
  })

  it('does not look like an empty ward when the read fails', async () => {
    const rt = makeRt()
    rt.db = {
      deliveries: {
        where: () => ({ equals: () => ({ toArray: () => Promise.reject(new Error('disk')) }) }),
      },
    } as unknown as KenelafiaDB
    render(<LabourWardBoard rt={rt} session={session} onOpenPatient={vi.fn()} onBack={vi.fn()} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(S.delivery.wardEmpty)).toBeNull()
  })
})
