// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { nowIso } from '@/core/clock'
import { S } from '@/i18n'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { orderImaging, recordImagingReport } from '@/repo/imaging'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { ImagingResultsToRead } from './ImagingResultsToRead'

let counter = 0
let db: KenelafiaDB
let repos: Repositories
let rt: AppRuntime
let patientId: string

const nurseCtx: WriteContext = {
  siteId: 's1',
  deviceId: 'd1',
  userId: 'nurse-1',
  role: 'Nurse',
  userName: 'Inf. Exemple',
}
const physicianCtx: WriteContext = {
  ...nurseCtx,
  userId: 'physician-1',
  role: 'Physician',
  userName: 'Dr Lecteur',
}
const nurse = {
  user: { role: 'Nurse', id: 'nurse-1', username: 'inf', name: 'Inf. Exemple' },
  ctx: nurseCtx,
} as unknown as Session

beforeEach(async () => {
  db = openDb(`test-imaging-to-read-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, keys)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: 's1',
    name: 'Centre B',
    codePrefix: 'CTB',
    createdAt: nowIso(),
    enrolledBy: 'physician-1',
  }
  await db.singletons.put(site)
  const patient = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1988-03-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    physicianCtx,
  )
  patientId = patient.id
  rt = { db, repos } as unknown as AppRuntime
})
afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(db.name)
})

async function reportForNurse(conclusion: string) {
  const order = await orderImaging(
    db,
    repos,
    { patientId, modality: 'radiography', indication: 'Toux fébrile', bodySite: 'Thorax' },
    nurseCtx,
  )
  return recordImagingReport(db, repos, order.id, { conclusion }, physicianCtx)
}

describe('ImagingResultsToRead', () => {
  it('shows nothing to a prescriber with nothing to read', async () => {
    // A request not reported yet, and a report its prescriber signed: neither is to read.
    await orderImaging(db, repos, { patientId, modality: 'ultrasound', indication: 'Douleur' }, nurseCtx)
    const own = await orderImaging(
      db,
      repos,
      { patientId, modality: 'ultrasound', indication: 'Douleur' },
      physicianCtx,
    )
    await recordImagingReport(db, repos, own.id, { conclusion: 'Normal' }, physicianCtx)
    const read = vi.spyOn(repos.imagingOrders, 'hydrateRows')
    const physician: Session = { ...nurse, ctx: physicianCtx }
    const first = render(<ImagingResultsToRead rt={rt} session={nurse} onOpenPatient={vi.fn()} />)
    const second = render(<ImagingResultsToRead rt={rt} session={physician} onOpenPatient={vi.fn()} />)
    // Settled, not merely not loaded yet.
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(first.container).toBeEmptyDOMElement()
    expect(second.container).toBeEmptyDOMElement()
  })

  it('shows a report signed by someone else, verified, and lets the prescriber mark it read', async () => {
    await reportForNurse('Pneumopathie basale droite')
    const onOpenPatient = vi.fn()
    const { container } = render(
      <ImagingResultsToRead rt={rt} session={nurse} onOpenPatient={onOpenPatient} />,
    )
    expect(await screen.findByText(S.imaging.toRead.title)).toBeInTheDocument()
    expect(screen.getByText('Pneumopathie basale droite')).toBeInTheDocument()
    expect(screen.getByText(S.imaging.toRead.awaiting)).toBeInTheDocument()
    // The conclusion is shown under its seal, checked, never assumed.
    expect(await screen.findByText(new RegExp(`Dr Lecteur`))).toBeInTheDocument()
    expect(screen.queryByText(S.imaging.integrityBroken)).toBeNull()

    fireEvent.click(screen.getByText('Traoré Awa', { exact: false }))
    expect(onOpenPatient).toHaveBeenCalledWith(patientId)

    fireEvent.click(screen.getByRole('button', { name: S.imaging.toRead.acknowledge }))
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })

  it('leaves out a report a colleague already read for the prescriber', async () => {
    const read = await reportForNurse('Normal')
    await reportForNurse('Fracture de la clavicule')
    await repos.imagingOrders.update(
      read.id,
      {
        reportAcknowledgement: {
          userId: 'nurse-2',
          userName: 'Inf. Collègue',
          at: '2026-12-10T09:00:00.000Z',
          contentHash: read.reportSignature!.contentHash,
        },
      },
      nurseCtx,
    )
    render(<ImagingResultsToRead rt={rt} session={nurse} onOpenPatient={vi.fn()} />)
    expect(await screen.findByText('Fracture de la clavicule')).toBeInTheDocument()
    expect(screen.queryByText('Normal')).toBeNull()
    expect(screen.getAllByRole('button', { name: S.imaging.toRead.acknowledge })).toHaveLength(1)
  })

  it('shows a failed read, never an empty list', async () => {
    await reportForNurse('Normal')
    vi.spyOn(repos.imagingOrders, 'hydrateRows').mockRejectedValue(new Error('unreadable'))
    render(<ImagingResultsToRead rt={rt} session={nurse} onOpenPatient={vi.fn()} />)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByText(S.imaging.toRead.title)).toBeInTheDocument()
  })
})
