// @vitest-environment jsdom
/**
 * Curated problem list on the chart. Sabotage: drop `clinical:write` gating on Curate —
 * a cashier session still calls `recordCondition`. Skip `window.confirm` on Resolve — resolve still
 * runs. Drop the projected-vs-active badge — the curate case no longer proves the status change.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import type { Session } from '@/auth/session'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { recordObservation, startEncounter } from '@/repo/clinical'
import { listPatientConditions } from '@/repo/conditions'
import { PatientProblemsPanel } from './PatientProblemsPanel'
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
  role: 'Physician',
}

const session = {
  user: { id: 'user-1', username: 'doc', name: 'Dr Test', role: 'Physician' },
  ctx,
  permissionOverrides: undefined,
} as unknown as Session

const readOnlySession = {
  user: { id: 'user-2', username: 'cash', name: 'Cashier', role: 'Cashier' },
  ctx: { ...ctx, userId: 'user-2', role: 'Cashier' },
  permissionOverrides: undefined,
} as unknown as Session

async function diagnose(code: string, date: string, conceptCode = 'diagnostic-general') {
  const enc = await startEncounter(
    db,
    repos,
    { patientId, typeCode: 'GEN', typeLabel: 'Consultation', at: date },
    ctx,
  )
  await recordObservation(
    db,
    repos,
    { encounterId: enc.id, patientId, conceptCode, value: code, effectiveDateTime: date },
    ctx,
  )
}

beforeEach(async () => {
  dbName = `test-problems-panel-${dbCounter++}`
  db = openDb(dbName)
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

describe('PatientProblemsPanel', () => {
  it('lists coded diagnoses by label, with no code column while no coding pack supplies one', async () => {
    await diagnose('PALUDISME', '2026-01-10')
    await diagnose('DIABETE-TYPE-2', '2026-03-01')

    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)

    expect(await screen.findByText(/Paludisme/)).toBeInTheDocument()
    expect(screen.getByText(/Diabète de type 2/)).toBeInTheDocument()
    expect(screen.getAllByText(S.patient.problemsStatusProjected).length).toBeGreaterThanOrEqual(1)
    expect(screen.queryByRole('columnheader', { name: S.patient.problemsColCode })).toBeNull()
  })

  it('shows the empty card when the patient has no coded diagnosis', async () => {
    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)
    expect(await screen.findByText(S.patient.problemsEmpty)).toBeInTheDocument()
    expect(screen.getByText(S.patient.problemsTitle)).toBeInTheDocument()
  })

  it('calls onOpenEncounter with the most recent encounter id', async () => {
    await diagnose('PALUDISME', '2026-01-10')
    const onOpen = vi.fn()
    render(
      <PatientProblemsPanel
        rt={{ db, repos } as never}
        session={session}
        patientId={patientId}
        onOpenEncounter={onOpen}
      />,
    )
    const link = await screen.findByRole('button', { name: /Paludisme/i })
    fireEvent.click(link)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(typeof onOpen.mock.calls[0][0]).toBe('string')
  })

  it('curates a projected diagnosis into an active problem', async () => {
    await diagnose('PALUDISME', '2026-01-10')
    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)
    fireEvent.click(await screen.findByRole('button', { name: S.patient.problemsCurate }))
    expect(await screen.findByText(S.patient.problemsStatusActive)).toBeInTheDocument()
    expect(screen.queryByText(S.patient.problemsStatusProjected)).toBeNull()
    const conditions = await listPatientConditions(db, repos, patientId)
    expect(conditions).toHaveLength(1)
    expect(conditions[0].code).toBe('PALUDISME')
    expect(conditions[0].clinicalStatus).toBe('active')
  })

  it('resolves an active problem after confirm, then reactivates it', async () => {
    await diagnose('HTA-ESSENTIELLE', '2026-02-01')
    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)
    fireEvent.click(await screen.findByRole('button', { name: S.patient.problemsCurate }))
    expect(await screen.findByText(S.patient.problemsStatusActive)).toBeInTheDocument()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: S.patient.problemsResolve }))
    expect(await screen.findByText(S.patient.problemsStatusResolved)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: S.patient.problemsReactivate }))
    expect(await screen.findByText(S.patient.problemsStatusRecurrence)).toBeInTheDocument()
    confirm.mockRestore()
  })

  it('adds a curated problem from the catalogue search', async () => {
    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)
    fireEvent.click(await screen.findByRole('button', { name: S.patient.problemsAdd }))
    fireEvent.change(screen.getByPlaceholderText(S.patient.problemsSearchPlaceholder), {
      target: { value: 'paludisme' },
    })
    // Exact catalogue row — "paludisme" also matches falciparum and other malaria codes.
    fireEvent.click(await screen.findByRole('button', { name: 'Paludisme' }))
    fireEvent.click(screen.getByRole('button', { name: S.patient.problemsSave }))
    expect(await screen.findByText(S.patient.problemsStatusActive)).toBeInTheDocument()
    expect(screen.getByText('Paludisme')).toBeInTheDocument()
  })

  it('offers the general urinary infection code beside the pregnancy one, and records the one picked', async () => {
    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)
    fireEvent.click(await screen.findByRole('button', { name: S.patient.problemsAdd }))
    fireEvent.change(screen.getByPlaceholderText(S.patient.problemsSearchPlaceholder), {
      target: { value: 'infection urinaire' },
    })
    // Both catalogs name this diagnosis INFECTION-URINAIRE; the picker must not collapse them.
    expect(
      await screen.findByRole('button', { name: 'Infection urinaire et grossesse' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Infection urinaire' }))
    fireEvent.click(screen.getByRole('button', { name: S.patient.problemsSave }))
    expect(await screen.findByText(S.patient.problemsStatusActive)).toBeInTheDocument()
    const [recorded] = await listPatientConditions(db, repos, patientId)
    expect(recorded).toMatchObject({ code: 'INFECTION-URINAIRE', conceptCode: 'diagnostic-general' })
    expect(screen.queryByText('Infection urinaire et grossesse')).toBeNull()
  })

  it('hides mutation controls without clinical:write', async () => {
    await diagnose('PALUDISME', '2026-01-10')
    render(
      <PatientProblemsPanel
        rt={{ db, repos } as never}
        session={readOnlySession}
        patientId={patientId}
      />,
    )
    expect(await screen.findByText(/Paludisme/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.patient.problemsAdd })).toBeNull()
    expect(screen.queryByRole('button', { name: S.patient.problemsCurate })).toBeNull()
  })

  it('does not resolve when confirm is refused', async () => {
    await diagnose('PALUDISME', '2026-01-10')
    render(<PatientProblemsPanel rt={{ db, repos } as never} session={session} patientId={patientId} />)
    fireEvent.click(await screen.findByRole('button', { name: S.patient.problemsCurate }))
    await screen.findByText(S.patient.problemsStatusActive)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    fireEvent.click(screen.getByRole('button', { name: S.patient.problemsResolve }))
    await waitFor(() => expect(confirm).toHaveBeenCalled())
    expect(screen.getByText(S.patient.problemsStatusActive)).toBeInTheDocument()
    confirm.mockRestore()
  })
})
