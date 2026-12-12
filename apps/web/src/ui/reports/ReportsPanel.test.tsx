// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
import type { Encounter, Patient } from '@kenelafia/domain/entities'
import { createReportDraft, listReportsForEncounter } from '@/repo/reports'
import { recordAllergy } from '@/repo/allergies'
import { ReportsPanel } from './ReportsPanel'
import { S } from '@/i18n'

vi.mock('@/reports/PrintConsultationReport', () => ({
  PrintConsultationReport: () => null,
}))
vi.mock('@/repo/clinical', async (importOriginal) => ({
  // The rest stays real: a letter reads the chart's active problems through it.
  ...(await importOriginal<typeof import('@/repo/clinical')>()),
  encounterObservations: vi.fn(async () => []),
}))
vi.mock('@/auth/practitioners', () => ({
  encounterPractitionerName: vi.fn(async () => 'Dr Test'),
}))

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patient: Patient
let encounter: Encounter

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'Physician',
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
  user: { id: ctx.userId, name: 'Dr Test', role: 'Physician' },
  ctx,
  permissionOverrides: null,
} as unknown as Session

beforeEach(async () => {
  dbName = `test-reports-panel-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put(site)
  patient = await repos.patients.create(
    {
      family: 'Koné',
      given: ['Mariam'],
      gender: 'female',
      birthDate: '1990-01-01',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  encounter = await repos.encounters.create(
    {
      patientId: patient.id,
      type: {
        coding: [
          {
            system: 'http://kenelafia.local/encounter-type',
            code: 'consultation',
            display: 'Consultation',
          },
        ],
        text: 'Consultation',
      },
      status: 'finished',
      periodStart: nowIso(),
    },
    ctx,
  )
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

describe('ReportsPanel', () => {
  it('loads sealed draft narrative into the editor and persists a save', async () => {
    await createReportDraft(
      db,
      repos,
      { patientId: patient.id, encounterId: encounter.id, narrative: 'Conclusion réelle.' },
      ctx,
    )

    render(
      <ReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patient={patient}
        encounter={encounter}
      />,
    )

    const area = await screen.findByLabelText(S.reports.narrativeLabel)
    await waitFor(() => expect(area).toHaveValue('Conclusion réelle.'))

    fireEvent.change(area, { target: { value: 'Conclusion réelle. Suite.' } })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.reports.saveDraft) }))

    expect(await screen.findByText(S.reports.saved)).toBeInTheDocument()
    await waitFor(() => expect(area).toHaveValue('Conclusion réelle. Suite.'))
  })

  it('offers a new draft when the consultation has none yet', async () => {
    render(
      <ReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patient={patient}
        encounter={encounter}
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(S.reports.newDraft) }))
    expect(await screen.findByLabelText(S.reports.narrativeLabel)).toBeInTheDocument()
  })

  it('keeps what is typed as soon as the editor is on screen', async () => {
    render(
      <ReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patient={patient}
        encounter={encounter}
      />,
    )
    // Typed the moment the field is drawn, before React has run what it does after drawing.
    const typed = new Promise<HTMLElement>((resolve) => {
      const seen = new MutationObserver(() => {
        const field = screen.queryByLabelText(S.reports.narrativeLabel)
        if (!field) return
        seen.disconnect()
        fireEvent.change(field, { target: { value: 'Vu ce jour.' } })
        resolve(field)
      })
      seen.observe(document.body, { childList: true, subtree: true })
    })
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(S.reports.newDraft) }))
    const field = await typed
    await waitFor(() =>
      expect(screen.getByRole('button', { name: new RegExp(S.reports.finalize) })).toBeEnabled(),
    )
    expect(field).toHaveValue('Vu ce jour.')
  })

  /**
   * The letter is the visit's own document, beside the report: it names its recipient and freezes
   * what the receiving clinician must know first, as the chart holds it at signature.
   */
  it('writes a referral letter: recipient required, the chart’s allergies frozen at signature', async () => {
    await recordAllergy(db, repos, { patientId: patient.id, allergenCode: 'PENICILLINE' }, ctx)
    const L = S.reports.letters
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <ReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patient={patient}
        encounter={encounter}
        variant="letter"
      />,
    )

    fireEvent.click(await screen.findByRole('button', { name: new RegExp(L.newReferral) }))
    const narrative = await screen.findByLabelText(L.narrativeLabelReferral)
    fireEvent.change(narrative, { target: { value: 'Avis cardiologique demandé.' } })
    const finalize = screen.getByRole('button', { name: new RegExp(S.reports.finalize) })
    // The editor shows as soon as the draft exists; its buttons stay off until the creation settles.
    await waitFor(() => expect(finalize).toBeEnabled())
    fireEvent.click(finalize)
    expect(await screen.findByRole('alert')).toHaveTextContent(L.recipientMissing)

    fireEvent.change(screen.getByLabelText(L.recipientLabel), {
      target: { value: 'Hôpital de district A' },
    })
    fireEvent.click(screen.getByRole('button', { name: new RegExp(S.reports.finalize) }))
    expect(await screen.findByText(L.signed)).toBeInTheDocument()
    expect(screen.getByText(new RegExp('Hôpital de district A'))).toBeInTheDocument()

    const [letter] = await listReportsForEncounter(db, repos, encounter.id)
    expect(letter).toMatchObject({ status: 'final', purpose: 'referral', title: L.titleReferral })
    const frozen = JSON.parse(letter?.contentSnapshot ?? '{}') as { letter?: { allergies: string[] } }
    expect(frozen.letter?.allergies).toHaveLength(1)
  })

  it('keeps letters and the consultation report in their own panels', async () => {
    await createReportDraft(
      db,
      repos,
      { patientId: patient.id, encounterId: encounter.id, narrative: 'Conclusion.' },
      ctx,
    )
    render(
      <ReportsPanel
        rt={{ db, repos } as never}
        site={site}
        session={session}
        patient={patient}
        encounter={encounter}
        variant="letter"
      />,
    )
    // The report's draft is not the letter's: the letter panel still offers to start one.
    expect(
      await screen.findByRole('button', { name: new RegExp(S.reports.letters.newReferral) }),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText(S.reports.narrativeLabel)).not.toBeInTheDocument()
  })
})
