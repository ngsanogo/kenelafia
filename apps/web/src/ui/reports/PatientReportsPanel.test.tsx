// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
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
import { amendReport, createReportDraft, finalizeReport } from '@/repo/reports'
import { PatientReportsPanel } from './PatientReportsPanel'
import { S } from '@/i18n'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patientId: string

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const site: SiteSingleton = {
  key: SINGLETON.site,
  siteId: ctx.siteId,
  name: 'CSCOM',
  codePrefix: 'CSK',
  createdAt: nowIso(),
  enrolledBy: ctx.userId,
}

const session = {
  user: { id: ctx.userId, name: 'Dr Super', role: 'ItAdmin' },
  ctx,
  permissionOverrides: null,
} as unknown as Session

beforeEach(async () => {
  dbName = `test-patient-reports-panel-${dbCounter++}`
  db = openDb(dbName)
  // Repositories built with a DEK, as in production. Without a key, the repo writes in cleartext
  // (repository.ts:308): every sealed field reads back off the raw row, hiding bugs a real session
  // would catch.
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put(site)
  const p = await repos.patients.create(
    {
      family: 'Diallo',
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
  await Dexie.delete(dbName)
})

describe('PatientReportsPanel', () => {
  it('empty state when the patient has no report', async () => {
    render(
      <PatientReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patientId={patientId}
        onOpenEncounter={vi.fn()}
      />,
    )
    expect(await screen.findByText(S.reports.nonePatient)).toBeInTheDocument()
  })

  it('renders a signed report, a superseded original, and a pending draft with distinct states', async () => {
    // A standalone signed report.
    const standalone = await createReportDraft(
      db,
      repos,
      { patientId, encounterId: 'enc-1', narrative: 'RAS.' },
      ctx,
    )
    await finalizeReport(db, repos, standalone.id, {}, ctx)

    // A finalized report amended → original superseded + a new draft.
    const original = await createReportDraft(
      db,
      repos,
      { patientId, encounterId: 'enc-2', narrative: 'Version 1.' },
      ctx,
    )
    await finalizeReport(db, repos, original.id, {}, ctx)
    await amendReport(db, repos, original.id, ctx)

    render(
      <PatientReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patientId={patientId}
        onOpenEncounter={vi.fn()}
      />,
    )

    // The standalone signed report shows the "Signed" state.
    expect(await screen.findByText(S.reports.statusFinal)).toBeInTheDocument()
    // The amended original is flagged superseded.
    expect(screen.getByText(S.reports.supersededBadge)).toBeInTheDocument()
    // The amendment is a pending draft, finalizable in its consultation.
    expect(screen.getByText(S.reports.draftBadge)).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: new RegExp(S.reports.finishInEncounter) }),
    ).toBeInTheDocument()
  })

  it('shows a loading skeleton, not a bare line, before reports arrive (#298)', async () => {
    // First render is the loading frame (the read resolves a microtask later). The migrated panel
    // renders <ListSkeleton> (role="status"); the old bare `<p>{loading}</p>` had no role.
    render(
      <PatientReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patientId={patientId}
        onOpenEncounter={vi.fn()}
      />,
    )
    expect(screen.getByRole('status')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})
