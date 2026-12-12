import { cleanup, render, type RenderResult } from '@testing-library/react'
import Dexie from 'dexie'
import { afterEach } from 'vitest'
import { generateDek, importDek } from '@/core/keyvault'
import { nowIso } from '@/core/clock'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { startEncounter } from '@/repo/clinical'
import { openDb } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { VisitForm } from '@/ui/patient/encounter/VisitForm'
import type { User } from '@kenelafia/domain/entities'
import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'

/**
 * A visit open on a real, sealed workstation store: what a test of the visit form asserts is what
 * reached that store. The test mocks the panels around the form, and the renderer if it types in a
 * simpler one. The store is closed and deleted after each test.
 */

const opened: (() => Promise<void>)[] = []

afterEach(async () => {
  cleanup()
  await Promise.all(opened.splice(0).map((close) => close()))
})

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

/** A form of one group of measures. */
export function measuresForm(items: FormItem[]): FormDefinition {
  return {
    code: 'test-visit',
    version: '1.0.0',
    title: 'Test visit',
    items: [{ linkId: 'sec', type: 'group', text: 'Mesures', items }],
  }
}

export type OpenVisit = Awaited<ReturnType<typeof openVisit>>

export async function openVisit(formDef: FormDefinition) {
  const dbName = `test-visit-${crypto.randomUUID()}`
  const db = openDb(dbName)
  opened.push(async () => {
    db.close()
    await Dexie.delete(dbName)
  })
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  const repos = makeRepositories(db, keys)
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
  const patient = await repos.patients.create(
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
  const encounter = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'MG', typeLabel: 'Médecine générale', at: '2026-04-01' },
    ctx,
  )
  const rt = { db, repos } as unknown as AppRuntime
  const user = {
    id: 'user-1',
    kind: 'User',
    name: 'Dr Awa',
    username: 'dawa',
    role: 'ItAdmin',
  } as unknown as User
  const session: Session = { user, ctx }

  return {
    ctx,
    db,
    repos,
    patient,
    encounter,
    show: (): RenderResult =>
      render(
        <VisitForm
          rt={rt}
          session={session}
          patient={patient}
          encounter={encounter}
          formDef={formDef}
          programId="general-medicine"
          onBack={() => {}}
          onDone={() => {}}
        />,
      ),
  }
}
