// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso, todayLocalIso } from '@/core/clock'
import { mergePatients } from '@/repo/patients'
import { RegisterPanel } from './RegisterPanel'
import type { AppRuntime } from '@/app/runtime'

/**
 * The ANC register must not come out blank on a real (sealed) database.
 *
 * `Encounter.status` lives inside `enc`, so a raw Dexie read makes `buildRegister`'s first filter
 * (`status === 'finished'`) match nothing — an empty register with no error or warning, which reads
 * as a facility with no activity. This suite runs on a sealed bench (a real DEK) so a regression
 * back to the raw read shows up as a wrongly empty register, not a false green.
 */
let db: KenelafiaDB
let repos: Repositories
let counter = 0

const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

const site = { name: 'CSCOM Test', city: 'Kati' } as unknown as SiteSingleton

function makeRt(): AppRuntime {
  return { db, repos } as unknown as AppRuntime
}

beforeEach(async () => {
  db = openDb(`test-register-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'CSCOM Test',
    codePrefix: 'CSK',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  })
})

afterEach(async () => {
  cleanup()
  db.close()
  await db.delete()
})

describe('RegisterPanel', () => {
  it('lists a finished visit of the period, read back through the sealed envelope', async () => {
    const today = todayLocalIso()
    const patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        readableId: 'CSK-0001',
        village: 'Kati',
        birthDate: '1998-04-12',
      } as never,
      ctx,
    )
    await repos.encounters.create(
      {
        patientId: patient.id,
        periodStart: `${today}T09:00:00.000Z`,
        status: 'finished',
        type: { text: 'CPN 1' },
      } as never,
      ctx,
    )

    render(<RegisterPanel rt={makeRt()} site={site} />)
    fireEvent.click(screen.getByRole('button', { name: /Générer/i }))

    // The patient appears only once `status` and `type.text` are decrypted — on raw rows the
    // register would be empty with no error.
    expect(await screen.findByText(/Traoré/)).toBeInTheDocument()
    // `type.text` is sealed too — its presence proves the visit itself was decrypted, not just
    // the patient row.
    expect(screen.getByText(/CPN 1/)).toBeInTheDocument()
  })

  it('gives one line to a woman seen on two records merged since', async () => {
    const today = todayLocalIso()
    const form = { family: 'Keïta', given: ['Mariam'], birthDate: '1997-05-02' }
    const kept = await repos.patients.create(form as never, ctx)
    const duplicate = await repos.patients.create(form as never, ctx)
    for (const [patientId, text] of [
      [duplicate.id, 'CPN 1'],
      [kept.id, 'CPN 2'],
    ]) {
      await repos.encounters.create(
        {
          patientId,
          periodStart: `${today}T09:00:00.000Z`,
          status: 'finished',
          type: { text },
        } as never,
        ctx,
      )
    }
    await mergePatients(db, repos, kept.id, duplicate.id, ctx)

    render(<RegisterPanel rt={makeRt()} site={site} />)
    fireEvent.click(screen.getByRole('button', { name: /Générer/i }))

    expect(await screen.findAllByText(/Keïta/)).toHaveLength(1)
    expect(screen.getByText(/CPN 1/)).toHaveTextContent('CPN 2')
  })

  it('leaves an unfinished visit out of the register', async () => {
    // Guards against "fixed it by removing the filter": the status must be read, not ignored.
    const today = todayLocalIso()
    const patient = await repos.patients.create(
      {
        family: 'Coulibaly',
        given: ['Fanta'],
        readableId: 'CSK-0002',
        birthDate: '1995-02-03',
      } as never,
      ctx,
    )
    await repos.encounters.create(
      {
        patientId: patient.id,
        periodStart: `${today}T09:00:00.000Z`,
        status: 'in-progress',
        type: { text: 'CPN 1' },
      } as never,
      ctx,
    )

    render(<RegisterPanel rt={makeRt()} site={site} />)
    fireEvent.click(screen.getByRole('button', { name: /Générer/i }))

    // The register is produced (the print view opened) and simply carries no row for her.
    expect(await screen.findByText(/CSCOM Test/)).toBeInTheDocument()
    expect(screen.queryByText(/Coulibaly/)).not.toBeInTheDocument()
  })
})
