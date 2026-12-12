// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { recordObservation, startEncounter } from '@/repo/clinical'
import { recordCondition } from '@/repo/conditions'
import * as allergiesRepo from '@/repo/allergies'
import * as vitalsRepo from '@/repo/patientSummary'
import { EncounterPatientStrip } from './EncounterPatientStrip'
import { usePatientClinicalContext } from './PatientClinicalContextLine'
import { fmt, S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'

/** The band as a visit screen draws it: the screen reads the context, the band shows it. */
function Strip({ rt, patient }: { rt: AppRuntime; patient: Patient }) {
  return <EncounterPatientStrip patient={patient} context={usePatientClinicalContext(rt, patient.id)} />
}

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string
let patient: Patient
const ctx: WriteContext = {
  siteId: 'site-1',
  deviceId: 'device-1',
  userId: 'user-1',
  role: 'ItAdmin',
}

async function recordHistory(conceptCode: string, value: string[], date: string) {
  const enc = await startEncounter(
    db,
    repos,
    { patientId: patient.id, typeCode: 'GEN', typeLabel: 'Consultation', at: date },
    ctx,
  )
  await recordObservation(
    db,
    repos,
    { encounterId: enc.id, patientId: patient.id, conceptCode, value, effectiveDateTime: date },
    ctx,
  )
}

beforeEach(async () => {
  dbName = `test-encounter-strip-${dbCounter++}`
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
  patient = await repos.patients.create(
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
})

afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  db.close()
  await Dexie.delete(dbName)
})

describe('EncounterPatientStrip', () => {
  it('shows the top structured history alongside the identity band', async () => {
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE'], '2026-01-10')
    await recordHistory('atcd-familiaux-codes', ['HTA_FAM'], '2026-02-01')

    render(<Strip rt={{ db, repos } as never} patient={patient} />)

    await screen.findByText(/HTA chronique/i)
    expect(screen.getAllByText(S.history.stripPrefix).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/HTA familiale/i)).toBeInTheDocument()
  })

  it('is the shared identity band, with its clinical line inside it', async () => {
    // The visit must name the patient exactly as the chart does: one band component,
    // the clinical line as its children, never a second hand-rolled identity header.
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE'], '2026-01-10')
    render(<Strip rt={{ db, repos } as never} patient={patient} />)

    const band = screen.getByRole('region', { name: S.patient.identityBand })
    expect(within(band).getByRole('heading', { level: 1 })).toHaveTextContent(/Diallo/)
    expect(await within(band).findByText(/HTA chronique/i)).toBeInTheDocument()
  })

  /** Pins the strip's loading triad: a failed allergy read must never look like "no allergies". */
  it('shows a loading placeholder before the context arrives, then removes it', async () => {
    render(<Strip rt={{ db, repos } as never} patient={patient} />)
    expect(screen.getByRole('status', { name: S.patient.stripLoading })).toBeInTheDocument()
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: S.patient.stripLoading })).toBeNull()
    })
  })

  it('shouts when the allergy read fails, instead of rendering "no allergy"', async () => {
    vi.spyOn(allergiesRepo, 'listActivePatientAllergies').mockRejectedValue(new Error('unreadable'))
    render(<Strip rt={{ db, repos } as never} patient={patient} />)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(S.patient.stripAllergyUnreadable)
    // Not the ordinary allergy flag, whose absence would read as "no known allergy".
    expect(screen.queryByText(S.patient.flagAllergy)).toBeNull()
  })

  it('still shows the free-text allergy summary when the STRUCTURED read fails', async () => {
    // The near-miss this pins: suppressing the allergy flag on a failed read would have hidden
    // `allergiesSummary`, which lives on the patient row and was never part of the failed query.
    // Hiding a known allergy on a prescribing screen is worse than the bug being fixed.
    const withSummary = { ...patient, allergiesSummary: 'Pénicilline (choc)' }
    vi.spyOn(allergiesRepo, 'listActivePatientAllergies').mockRejectedValue(new Error('unreadable'))
    render(<Strip rt={{ db, repos } as never} patient={withSummary} />)

    expect(await screen.findByText(S.patient.flagAllergy)).toBeInTheDocument()
    expect(screen.getByText(/Pénicilline/)).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent(S.patient.stripAllergyUnreadable)
  })

  it('keeps the rest of the strip when ONE read fails', async () => {
    // `allSettled` costs one chip; `Promise.all` would lose four good reads to one bad one.
    await recordHistory('atcd-medicaux-codes', ['HTA_CHRONIQUE'], '2026-01-10')
    vi.spyOn(vitalsRepo, 'latestPatientVitals').mockRejectedValue(new Error('unreadable'))
    render(<Strip rt={{ db, repos } as never} patient={patient} />)

    await screen.findByText(/HTA chronique/i)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(S.patient.stripIncomplete)
  })

  it('shows no alert at all when every read succeeds', async () => {
    // The mirror-image check: a strip that always warns teaches clinicians to ignore the warning.
    render(<Strip rt={{ db, repos } as never} patient={patient} />)
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: S.patient.stripLoading })).toBeNull()
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  async function recordAllergies(...labels: string[]) {
    for (const customLabel of labels) {
      await allergiesRepo.recordAllergy(
        db,
        repos,
        { patientId: patient.id, allergenCode: 'AUTRE', customLabel },
        ctx,
      )
    }
  }
  /** The entries of one group, once every read has answered: the free text shows before them. */
  async function named(label: string) {
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: S.patient.stripLoading })).toBeNull()
    })
    return within(screen.getByRole('list', { name: label }))
      .getAllByRole('listitem')
      .map((item) => item.textContent?.replace(/,$/, ''))
  }

  it('names every allergy, however many there are', async () => {
    await recordAllergies('Pénicilline', 'Aspirine', 'Latex', 'Arachide', 'Iode')
    render(<Strip rt={{ db, repos } as never} patient={patient} />)
    expect((await named(S.patient.allergies)).sort()).toEqual([
      'Arachide',
      'Aspirine',
      'Iode',
      'Latex',
      'Pénicilline',
    ])
  })

  it('keeps the allergy typed as free text beside the structured ones', async () => {
    await recordAllergies('Latex')
    const withSummary = { ...patient, allergiesSummary: 'Pénicilline (choc)' }
    render(<Strip rt={{ db, repos } as never} patient={withSummary} />)
    expect(await named(S.patient.allergies)).toEqual(['Latex', 'Pénicilline (choc)'])
  })

  it('does not say the same allergy twice', async () => {
    await recordAllergies('Pénicilline')
    const withSummary = { ...patient, allergiesSummary: ' pénicilline ' }
    render(<Strip rt={{ db, repos } as never} patient={withSummary} />)
    expect(await named(S.patient.allergies)).toEqual(['Pénicilline'])
  })

  it('never shows one patient’s allergies under another’s name, even after a late read', async () => {
    await recordAllergies('Pénicilline')
    const child = { ...patient, id: 'child', given: ['Issa'] }
    const read = allergiesRepo.listActivePatientAllergies
    let answerLate = () => {}
    vi.spyOn(allergiesRepo, 'listActivePatientAllergies').mockImplementation(async (d, r, id) => {
      const rows = await read(d, r, id)
      if (id === patient.id) await new Promise<void>((resolve) => (answerLate = resolve))
      return rows
    })
    const rt = { db, repos } as never
    const { rerender } = render(<Strip rt={rt} patient={patient} />)
    await waitFor(() => expect(allergiesRepo.listActivePatientAllergies).toHaveBeenCalledTimes(1))
    rerender(<Strip rt={rt} patient={child} />)
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: S.patient.stripLoading })).toBeNull()
    })
    answerLate()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Issa/)
    expect(screen.queryByText(/Pénicilline/)).toBeNull()
  })

  it('limits the history to three items, and says how many more there are', async () => {
    await recordHistory(
      'atcd-medicaux-codes',
      ['HTA_CHRONIQUE', 'DIABETE', 'ASTHME', 'VIH'],
      '2026-01-10',
    )

    render(<Strip rt={{ db, repos } as never} patient={patient} />)

    await screen.findByText(/HTA chronique/i)
    const items = within(screen.getByRole('list', { name: S.history.stripPrefix })).getAllByRole(
      'listitem',
    )
    expect(items).toHaveLength(4)
    expect(items[3]).toHaveTextContent(fmt(S.worklist.andMore, { n: 1 }))
  })

  it('shows curated active problems, not bare visit diagnoses', async () => {
    // Sabotage: switch the strip back to listPatientProblems — Paludisme appears without curation.
    const enc = await startEncounter(
      db,
      repos,
      { patientId: patient.id, typeCode: 'GEN', typeLabel: 'Consultation', at: '2026-03-01' },
      ctx,
    )
    await recordObservation(
      db,
      repos,
      {
        encounterId: enc.id,
        patientId: patient.id,
        conceptCode: 'diagnostic-general',
        value: 'PALUDISME',
        effectiveDateTime: '2026-03-01',
      },
      ctx,
    )
    render(<Strip rt={{ db, repos } as never} patient={patient} />)
    await waitFor(() => {
      expect(screen.queryByRole('status', { name: S.patient.stripLoading })).toBeNull()
    })
    expect(screen.queryByText(/Paludisme/i)).toBeNull()
    cleanup()

    await recordCondition(
      db,
      repos,
      { patientId: patient.id, conceptCode: 'diagnostic-general', code: 'HTA-ESSENTIELLE' },
      ctx,
    )
    render(<Strip rt={{ db, repos } as never} patient={patient} />)
    expect(await screen.findByText(/HTA essentielle|Hypertension/i)).toBeInTheDocument()
    expect(screen.queryByText(/Paludisme/i)).toBeNull()
  })
})
