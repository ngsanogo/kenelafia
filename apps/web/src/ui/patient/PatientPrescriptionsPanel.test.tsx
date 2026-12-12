// @vitest-environment jsdom
/** Revise-chain badges, seal status, and renew only on the latest sealed row. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { prescribe, revisePrescription } from '@/repo/prescriptions'
import { PatientPrescriptionsPanel } from './PatientPrescriptionsPanel'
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

const LINES = [
  { code: 'PARA-500', label: 'Paracétamol 500 mg', dci: 'Paracétamol', dosage: '1 comprimé x3/j' },
]

beforeEach(async () => {
  dbName = `test-rx-panel-${dbCounter++}`
  db = openDb(dbName)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Cabinet',
    codePrefix: 'CAB',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  } satisfies SiteSingleton)
  const p = await repos.patients.create(
    {
      family: 'Keita',
      given: ['Aminata'],
      gender: 'female',
      birthDate: '1990-05-15',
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

describe('PatientPrescriptionsPanel', () => {
  it('marks the original as superseded and the successor as a revision', async () => {
    const original = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await revisePrescription(
      db,
      repos,
      original.id,
      {
        patientId,
        lines: [{ ...LINES[0], dosage: '1 comprimé x2/j' }],
      },
      ctx,
    )

    render(<PatientPrescriptionsPanel rt={{ db, repos } as never} patientId={patientId} />)

    expect(await screen.findByText(S.prescription.supersededBadge)).toBeInTheDocument()
    expect(screen.getByText(S.prescription.revisionBadge)).toBeInTheDocument()
    expect(screen.getByText(/1 comprimé x2\/j/)).toBeInTheDocument()
    expect(screen.getByText(/1 comprimé x3\/j/)).toBeInTheDocument()
    expect(screen.getAllByText(S.prescription.statusActive)).toHaveLength(1)
    expect(screen.getAllByText(S.prescription.sealIntact)).toHaveLength(2)
    expect(screen.queryByText(S.prescription.sealBroken)).toBeNull()
  })

  it('says that a course is over, and how each medicine was to be taken', async () => {
    const lines = [{ ...LINES[0], frequency: 'toutes les 8 h', durationDays: 5 }]
    await prescribe(db, repos, { patientId, lines }, ctx)
    const old = await prescribe(db, repos, { patientId, lines }, ctx)
    await repos.prescriptions.update(old.id, { prescribedAt: '2020-01-01T09:00:00.000Z' }, ctx)

    render(<PatientPrescriptionsPanel rt={{ db, repos } as never} patientId={patientId} />)

    expect(await screen.findByText(S.prescription.statusEnded)).toBeInTheDocument()
    expect(screen.getAllByText(S.prescription.statusActive)).toHaveLength(1)
    expect(screen.getAllByText('toutes les 8 h · 5 j')).toHaveLength(2)
  })

  it('flags a prescription whose lines no longer match its seal', async () => {
    const rx = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await repos.prescriptions.update(rx.id, { lines: [{ ...rx.lines[0], dosage: '6 cp/j' }] }, ctx)

    render(<PatientPrescriptionsPanel rt={{ db, repos } as never} patientId={patientId} />)

    expect(await screen.findByText(S.prescription.sealBroken)).toBeInTheDocument()
    expect(screen.queryByText(S.prescription.sealIntact)).toBeNull()
  })

  it('offers to renew the latest of a chain, never the replaced one nor one whose seal fails', async () => {
    const original = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    const revision = await revisePrescription(
      db,
      repos,
      original.id,
      { patientId, lines: [{ ...LINES[0], dosage: '1 comprimé x2/j' }] },
      ctx,
    )
    const tampered = await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    await repos.prescriptions.update(tampered.id, { lines: [{ ...LINES[0], dosage: '6 cp/j' }] }, ctx)
    const onRenew = vi.fn()

    render(
      <PatientPrescriptionsPanel rt={{ db, repos } as never} patientId={patientId} onRenew={onRenew} />,
    )

    const renew = await screen.findAllByRole('button', { name: S.prescription.renew })
    expect(renew).toHaveLength(1)
    fireEvent.click(renew[0])
    expect(onRenew).toHaveBeenCalledWith(expect.objectContaining({ id: revision.id }))
  })

  it('offers no renewal to whoever may not prescribe', async () => {
    await prescribe(db, repos, { patientId, lines: LINES }, ctx)
    render(<PatientPrescriptionsPanel rt={{ db, repos } as never} patientId={patientId} />)
    expect(await screen.findByText(S.prescription.sealIntact)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: S.prescription.renew })).toBeNull()
  })

  it('shows the empty copy when the patient has no prescription', async () => {
    render(<PatientPrescriptionsPanel rt={{ db, repos } as never} patientId={patientId} />)
    expect(await screen.findByText(S.patient.prescriptionsEmpty)).toBeInTheDocument()
  })
})
