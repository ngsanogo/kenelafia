// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import type { Session } from '@/auth/session'
import { ReadGuard } from '@/auth/readGuard'
import { addAttachment } from '@/repo/attachments'
import { ImagingOrderAttachmentsPanel } from './ImagingOrderAttachmentsPanel'
import { S } from '@/i18n'

const readGuard = new ReadGuard()
readGuard.set({ kind: 'open', reason: 'component test: not exercising read authorization' })

let db: KenelafiaDB
let repos: Repositories
let kp: SessionKeyProvider
let counter = 0
let patientId: string
let encounterId: string

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

const sessionFor = (role: WriteContext['role']): Session =>
  ({
    user: { id: ctx.userId, name: 'Dr', role },
    ctx: { ...ctx, role },
    permissionOverrides: null,
  }) as unknown as Session

beforeEach(async () => {
  db = openDb(`test-imaging-order-att-${counter++}`)
  kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
  const enc = await repos.encounters.create(
    {
      patientId: p.id,
      type: { coding: [], text: 'Consultation' },
      status: 'finished',
      periodStart: nowIso(),
    },
    ctx,
  )
  encounterId = enc.id
})
afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(db.name)
})

describe('ImagingOrderAttachmentsPanel', () => {
  it('shows imaging subtitle and lists only files for this exam scope', async () => {
    const otherEnc = await repos.encounters.create(
      {
        patientId,
        type: { coding: [], text: 'Autre' },
        status: 'finished',
        periodStart: nowIso(),
      },
      ctx,
    )
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])
    await addAttachment(
      db,
      repos,
      {
        patientId,
        encounterId,
        title: 'Radio consultation',
        category: 'imaging',
        contentType: 'image/png',
        fileName: 'a.png',
        bytes: png.buffer,
      },
      ctx,
    )
    await addAttachment(
      db,
      repos,
      {
        patientId,
        encounterId: otherEnc.id,
        title: 'Radio autre visite',
        category: 'imaging',
        contentType: 'image/png',
        fileName: 'b.png',
        bytes: png.buffer,
      },
      ctx,
    )
    await addAttachment(
      db,
      repos,
      {
        patientId,
        title: 'Courrier patient',
        category: 'other',
        contentType: 'application/pdf',
        fileName: 'c.pdf',
        bytes: png.buffer,
      },
      ctx,
    )

    render(
      <ImagingOrderAttachmentsPanel
        rt={{ db, repos, readGuard } as never}
        session={sessionFor('Physician')}
        order={{ patientId, encounterId }}
      />,
    )

    expect(await screen.findByText(S.imaging.images)).toBeInTheDocument()
    expect(await screen.findByText('Radio consultation')).toBeInTheDocument()
    expect(screen.queryByText('Radio autre visite')).toBeNull()
    expect(screen.queryByText('Courrier patient')).toBeNull()
  })

  it('pre-selects the imaging category on upload', async () => {
    render(
      <ImagingOrderAttachmentsPanel
        rt={{ db, repos, readGuard } as never}
        session={sessionFor('Physician')}
        order={{ patientId }}
      />,
    )
    const select = await screen.findByLabelText(S.attachments.category)
    expect(select).toHaveValue('imaging')
  })
})
