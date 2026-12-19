// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { orderImaging, recordImagingReport } from '@/repo/imaging'
import { ImagingReportSignature } from './ImagingReportSignature'

/**
 * The signatory line under a radiology report must recompute the seal — same contract as
 * `SignedReportView` for consultation reports.
 */

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

beforeEach(async () => {
  db = openDb(`test-imaging-sig-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Imagerie',
    codePrefix: 'IMG',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Cissé',
      given: ['Oumou'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  cleanup()
  await db.delete()
})

async function signedOrder(): Promise<ImagingOrder> {
  const o = await orderImaging(
    db,
    repos,
    { patientId, modality: 'radiography', indication: 'Douleur thoracique' },
    ctx,
  )
  return recordImagingReport(db, repos, o.id, { findings: 'Pas de foyer', conclusion: 'Normal' }, ctx)
}

describe('ImagingReportSignature — the line tells the truth', () => {
  it('shows the signatory when the seal matches', async () => {
    const order = await signedOrder()
    render(<ImagingReportSignature order={order} />)
    await waitFor(() => expect(screen.getByText(/Signé par/)).toBeInTheDocument())
    expect(screen.queryByText(/modifié après sa signature/)).not.toBeInTheDocument()
  })

  it('warns when report text changed after signing', async () => {
    const order = await signedOrder()
    const tampered = { ...order, reportConclusion: 'Texte remplacé après signature.' }
    render(<ImagingReportSignature order={tampered} />)
    await waitFor(() => expect(screen.getByText(/modifié après sa signature/)).toBeInTheDocument())
    expect(screen.queryByText(/Signé par/)).not.toBeInTheDocument()
  })

  it('renders nothing when there is no signature', async () => {
    const order = await orderImaging(
      db,
      repos,
      { patientId, modality: 'ultrasound', indication: 'Suivi grossesse' },
      ctx,
    )
    const { container } = render(<ImagingReportSignature order={order} />)
    await waitFor(() => expect(container).toBeEmptyDOMElement())
  })
})
