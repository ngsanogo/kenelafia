// @vitest-environment jsdom
/**
 * Billing a visit from the visit, by someone who holds the till and not the price list: a nurse given
 * `billing:manage` by an exception. Sabotage: seed the default prices whoever bills; the act is
 * refused before any invoice.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { seedDefaultTariffs } from '@/repo/billing'
import { startEncounter } from '@/repo/clinical'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import type { User } from '@kenelafia/domain/entities'
import type { AppRuntime } from '@/app/runtime'
import { S } from '@/i18n'
import { VisitForm } from './VisitForm'

vi.mock('@/ui/patient/EncounterPatientStrip', () => ({ EncounterPatientStrip: () => null }))
vi.mock('@/ui/attachments/EncounterAttachmentsPanel', () => ({ EncounterAttachmentsPanel: () => null }))
vi.mock('@/ui/shell/ClinicalContentWarning', () => ({ ClinicalContentWarning: () => null }))
vi.mock('@/ui/reports/ReportsPanel', () => ({ ReportsPanel: () => null }))
vi.mock('@/ui/patient/PregnancyFlowsheetPanel', () => ({ PregnancyFlowsheetPanel: () => null }))

const admin: WriteContext = { siteId: 'site-1', deviceId: 'device-1', userId: 'admin', role: 'ItAdmin' }
const dbName = 'test-visitform-billing'
let db: KenelafiaDB
let repos: Repositories

beforeEach(async () => {
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: admin.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: '2026-10-01T08:00:00.000Z',
    enrolledBy: admin.userId,
  } satisfies SiteSingleton)
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

it('a nurse given the till bills the visit at the prices that exist', async () => {
  await seedDefaultTariffs(db, repos, admin)
  const patient = await repos.patients.create(
    {
      family: 'Traoré',
      given: ['Modibo'],
      gender: 'male',
      birthDate: '1980-06-30',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    admin,
  )
  const encounter = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Consultation générale', at: '2026-10-14' },
    admin,
  )
  const permissionOverrides = { grant: ['billing:manage' as const], revoke: [] }
  const ctx: WriteContext = { ...admin, userId: 'nurse', role: 'Nurse', permissionOverrides }
  const user = { id: 'nurse', kind: 'User', name: 'Awa', username: 'awa', role: 'Nurse' }

  render(
    <VisitForm
      rt={{ db, repos } as unknown as AppRuntime}
      session={{ user: user as unknown as User, ctx, permissionOverrides }}
      patient={patient}
      encounter={encounter}
      formDef={{ code: 'test-general', version: '1.0.0', title: 'Consultation générale', items: [] }}
      programId="general-medicine"
      onBack={() => undefined}
      onDone={() => undefined}
    />,
  )
  fireEvent.click(await screen.findByRole('button', { name: S.encounter.billConsultation }))

  await waitFor(async () => {
    const [invoice] = await repos.invoices.listActive()
    expect(invoice).toMatchObject({ encounterId: encounter.id, createdBy: 'nurse' })
  })
  expect(screen.queryByText(S.encounter.billError)).toBeNull()
})
