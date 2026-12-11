// @vitest-environment jsdom
/**
 * This suite writes sealed fields, under a session DEK: `listEncounterAttachments` reads through
 * the repository, not Dexie directly. The index fields stay clear (`patientId`, `encounterId`,
 * `category`, `sha256`, `objectKey`, `uploadStatus`), but the file name and MIME type are sealed,
 * so a raw Dexie read would list documents with no name.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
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
import { EncounterAttachmentsPanel } from './EncounterAttachmentsPanel'
import { S } from '@/i18n'
import { emitSyncApplied } from '@/sync/syncApplied'

/** The panel's read guard is mandatory; an open scope lets the list load — read authorization
 * is covered in `attachments.test.ts` / `readGuardMiddleware.test.ts`, not here. */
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
  db = openDb(`test-enc-attachments-${counter++}`)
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

describe('EncounterAttachmentsPanel', () => {
  it('shows encounter subtitle and lists encounter-scoped documents only', async () => {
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
        title: 'Doc consultation A',
        category: 'lab-result',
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
        title: 'Doc consultation B',
        category: 'other',
        contentType: 'image/png',
        fileName: 'b.png',
        bytes: png.buffer,
      },
      ctx,
    )

    render(
      <EncounterAttachmentsPanel
        rt={{ db, repos, readGuard } as never}
        session={sessionFor('Physician')}
        patientId={patientId}
        encounterId={encounterId}
      />,
    )

    expect(await screen.findByText(S.attachments.encounterSubtitle)).toBeInTheDocument()
    expect(await screen.findByText('Doc consultation A')).toBeInTheDocument()
    expect(screen.queryByText('Doc consultation B')).toBeNull()
  })

  it('follows a sync: the upload status it changed, and a new document from a colleague', async () => {
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13])
    const add = (title: string) =>
      addAttachment(
        db,
        repos,
        {
          patientId,
          encounterId,
          title,
          category: 'lab-result',
          contentType: 'image/png',
          fileName: 'a.png',
          bytes: png.buffer,
        },
        ctx,
      )
    const mine = await add('Doc envoyé')
    await db.attachments.update(mine.id, { uploadStatus: 'pending-upload' })
    render(
      <EncounterAttachmentsPanel
        rt={{ db, repos, readGuard } as never}
        session={sessionFor('Physician')}
        patientId={patientId}
        encounterId={encounterId}
      />,
    )
    expect(await screen.findByText(S.attachments.syncStatus['pending-upload'])).toBeInTheDocument()

    await db.attachments.update(mine.id, { uploadStatus: 'synced' })
    await add('Doc du collègue')
    act(() => emitSyncApplied())

    expect(await screen.findByText(S.attachments.syncStatus.synced)).toBeInTheDocument()
    expect(await screen.findByText('Doc du collègue')).toBeInTheDocument()
  })
})
