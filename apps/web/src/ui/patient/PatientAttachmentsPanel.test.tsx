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
import { PatientAttachmentsPanel } from './PatientAttachmentsPanel'
import { S } from '@/i18n'

/** The add-form gate is what these tests exercise, not read authorization, so an open scope lets the
 * list load and keeps the focus on write permission. */
const readGuard = new ReadGuard()
readGuard.set({ kind: 'open', reason: 'component test: not exercising read authorization' })

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' }

const sessionFor = (role: WriteContext['role']): Session =>
  ({
    user: { id: ctx.userId, name: 'Dr', role },
    ctx: { ...ctx, role },
    permissionOverrides: null,
  }) as unknown as Session

beforeEach(async () => {
  db = openDb(`test-attachments-panel-${counter++}`)
  // Repositories built with a DEK, as in production: without a key the repo writes in cleartext and
  // the suite would stay green on broken code.
  const kp = new SessionKeyProvider()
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
})
afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(db.name)
})

describe('PatientAttachmentsPanel', () => {
  it('shows the empty state and the add form for a writer', async () => {
    render(
      <PatientAttachmentsPanel
        rt={{ db, repos, readGuard } as never}
        session={sessionFor('Physician')}
        patientId={patientId}
      />,
    )
    expect(await screen.findByText(S.attachments.empty)).toBeInTheDocument()
    expect(screen.getByText(S.attachments.add)).toBeInTheDocument()
  })

  it('hides the add form for a read-only role (no clinical:write)', async () => {
    render(
      <PatientAttachmentsPanel
        rt={{ db, repos, readGuard } as never}
        session={sessionFor('TechnicalSupport')}
        patientId={patientId}
      />,
    )
    expect(await screen.findByText(S.attachments.empty)).toBeInTheDocument()
    expect(screen.queryByText(S.attachments.add)).toBeNull()
  })
})
