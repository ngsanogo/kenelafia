// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import Dexie from 'dexie'
import { PatientForm } from './PatientForm'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { derivePatientFields } from '@kenelafia/domain/normalize'
import { nowIso } from '@/core/clock'

/**
 * Emptying an optional field must clear it in storage. `stripProtected` drops `undefined`, so a
 * naive empty→undefined update would silently keep the old value.
 */

const ctx = { siteId: 'site-1', deviceId: 'device-1', userId: 'user-1', role: 'Physician' } as const
const session = { user: { role: ctx.role }, ctx } as unknown as Session

const TEXT_FIELDS = [
  ['village', S.patient.village, 'Kléla'],
  ['commune', S.patient.commune, 'Sikasso'],
  ['phone', S.patient.phone, '00761122'],
  ['email', S.patient.email, 'awa@example.org'],
  ['address', S.patient.address, 'Rue 12'],
  ['city', S.patient.city, 'Demo city'],
  ['region', S.patient.region, 'Sikasso'],
  ['nationality', S.patient.nationality, 'Malienne'],
  ['occupation', S.patient.occupation, 'Commerçante'],
  ['emergencyContactName', S.patient.emergencyContact, 'Bakary Traoré'],
  ['emergencyContactPhone', S.patient.emergencyContactPhone, '00334455'],
  ['allergiesSummary', S.patient.allergies, 'Pénicilline'],
  ['medicalHistorySummary', S.patient.medicalHistory, 'Asthme'],
  ['adminNotes', S.patient.adminNotes, 'Préfère le matin'],
] as const satisfies readonly (readonly [keyof Patient, string, string])[]

const CHOICE_FIELDS = [
  ['maritalStatus', S.patient.maritalStatus, 'married'],
  ['bloodGroup', S.patient.bloodGroup, 'O'],
  ['rhesus', S.patient.rhesus, 'positive'],
] as const satisfies readonly (readonly [keyof Patient, string, string])[]

let db: KenelafiaDB
let repos: Repositories
let dbName: string
let counter = 0

beforeEach(async () => {
  dbName = `test-patient-rectification-${counter++}`
  db = openDb(dbName)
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
})

afterEach(async () => {
  cleanup()
  db.close()
  await Dexie.delete(dbName)
})

async function fullyFilledPatient(): Promise<Patient> {
  return repos.patients.create(
    {
      family: 'Traoré',
      given: ['Awa'],
      gender: 'female',
      birthDate: '1994-05-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
      ...Object.fromEntries(TEXT_FIELDS.map(([field, , value]) => [field, value])),
      ...Object.fromEntries(CHOICE_FIELDS.map(([field, , value]) => [field, value])),
      identifiers: [{ system: 'insurance', value: 'AMO-77' }],
    },
    ctx,
  )
}

function renderForm(patient: Patient): {
  saved: Promise<Patient>
  rerender: (patient: Patient) => void
} {
  let resolveSaved: (p: Patient) => void = () => {}
  const saved = new Promise<Patient>((resolve) => {
    resolveSaved = resolve
  })
  const rt = {
    patientIndex: { findDuplicates: () => [], apply: () => {} },
    repos,
  } as unknown as AppRuntime
  const form = (record: Patient) => (
    <PatientForm
      rt={rt}
      session={session}
      patient={record}
      onSaved={resolveSaved}
      onOpenExisting={() => {}}
      onCancel={() => {}}
    />
  )
  const view = render(form(patient))
  return { saved, rerender: (record) => view.rerender(form(record)) }
}

function chooseUnknown(label: string): void {
  // React Aria's Select opens on keyboard activation of its trigger (see primitives.test.tsx).
  const trigger = screen.getByRole('button', { name: new RegExp(label) })
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(screen.getByRole('option', { name: S.patient.genderUnknown }))
}

describe('PatientForm — rectification: every optional field can be emptied', () => {
  it('erases every emptied field from the stored record', async () => {
    const patient = await fullyFilledPatient()
    const { saved } = renderForm(patient)

    for (const [, label] of TEXT_FIELDS) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } })
    }
    for (const [, label] of CHOICE_FIELDS) chooseUnknown(label)
    fireEvent.click(screen.getByRole('button', { name: S.patient.identifierRemove }))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    const read = await repos.patients.get(patient.id)
    for (const [field, , value] of TEXT_FIELDS) {
      expect(read?.[field], `${field} survived the clear`).toBeFalsy()
      expect(JSON.stringify(read), `${field} still readable somewhere`).not.toContain(value)
    }
    for (const [field] of CHOICE_FIELDS) expect(read?.[field], field).toBe('unknown')
    expect(read?.identifiers ?? []).toEqual([])
    expect(read?.family).toBe('Traoré')
  })

  it('an untouched save rewrites nothing it did not change', async () => {
    const patient = await fullyFilledPatient()
    const { saved } = renderForm(patient)
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    const read = await repos.patients.get(patient.id)
    for (const [field, , value] of TEXT_FIELDS) expect(read?.[field], field).toBe(value)
    for (const [field, , value] of CHOICE_FIELDS) expect(read?.[field], field).toBe(value)
    expect(read?.identifiers).toEqual([{ system: 'insurance', value: 'AMO-77' }])
  })
})

/** Recomputed by the repository from the current record, never typed. */
const DERIVED = Object.keys(
  derivePatientFields({ family: 'A', given: ['B'], birthDate: '2000-01-01', phone: '00761122' }),
)

/**
 * The typed fields the last write says it changed: their clocks move, so they then win the merge.
 */
async function lastChangedFields(id: string): Promise<string[]> {
  const entries = await db.changeLog.where('entityId').equals(id).sortBy('seq')
  return (entries.at(-1)?.changedFields ?? []).filter((f) => !DERIVED.includes(f)).sort()
}

/**
 * The form holds the record as it was when it opened. Whatever arrives after that, from a colleague
 * through the sync, must survive a save that did not touch it.
 */
describe('PatientForm — a save writes only what the person changed', () => {
  it('keeps the correction a colleague made while the form was open', async () => {
    const patient = await fullyFilledPatient()
    const { saved } = renderForm(patient)
    await repos.patients.update(
      patient.id,
      { phone: '00998877', allergiesSummary: 'Arachide' },
      { ...ctx, deviceId: 'device-2', userId: 'user-2' },
    )

    fireEvent.change(screen.getByLabelText(S.patient.occupation), { target: { value: 'Couturière' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    const read = await repos.patients.get(patient.id)
    expect(read?.occupation).toBe('Couturière')
    expect(read?.phone).toBe('00998877')
    expect(read?.allergiesSummary).toBe('Arachide')
    expect(await lastChangedFields(patient.id)).toEqual(['occupation'])
  })

  it('writes nothing when nothing changed', async () => {
    const patient = await fullyFilledPatient()
    const { saved } = renderForm(patient)
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))

    // What the screen and the search index receive is still the whole record.
    expect(await saved).toMatchObject({ id: patient.id, family: 'Traoré', phone: '00761122' })
    expect((await repos.patients.get(patient.id))?.version).toBe(patient.version)
    expect(await db.changeLog.where('entityId').equals(patient.id).count()).toBe(1)
  })

  it('compares with the form as it opened, even if the caller passes a newer record', async () => {
    const patient = await fullyFilledPatient()
    const { saved, rerender } = renderForm(patient)
    const newer = await repos.patients.update(patient.id, { phone: '00998877' }, ctx)
    rerender(newer)

    fireEvent.change(screen.getByLabelText(S.patient.occupation), { target: { value: 'Couturière' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    expect((await repos.patients.get(patient.id))?.phone).toBe('00998877')
  })

  it('never moves an estimated birth date, or a legacy blood group, that nobody touched', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1990-03-15',
        birthDatePrecision: 'estimated-age',
        birthDateEstimated: true,
        birthDateRaw: '~30 ans',
        estimatedAgeYears: 30,
        bloodGroup: 'A+' as never,
      },
      ctx,
    )
    const { saved } = renderForm(patient)
    fireEvent.change(screen.getByLabelText(S.patient.phone), { target: { value: '00998877' } })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    const read = await repos.patients.get(patient.id)
    expect(read?.birthDate).toBe('1990-03-15')
    expect(read?.bloodGroup).toBe('A+')
    expect(await lastChangedFields(patient.id)).toEqual(['phone'])
  })

  it('clears the date of death with its mark', async () => {
    const patient = await repos.patients.create(
      {
        family: 'Traoré',
        given: ['Awa'],
        gender: 'female',
        birthDate: '1994-05-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
        deceasedBoolean: true,
        deceasedDateTime: '2026-01-10',
      },
      ctx,
    )
    const { saved } = renderForm(patient)
    fireEvent.click(screen.getByRole('checkbox', { name: S.patient.deceased }))
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    const read = await repos.patients.get(patient.id)
    expect(read?.deceasedBoolean).toBe(false)
    expect(read?.deceasedDateTime).toBeFalsy()
    expect(await lastChangedFields(patient.id)).toEqual(['deceasedBoolean', 'deceasedDateTime'])
  })

  it('writes the birth date and what qualifies it together', async () => {
    const patient = await fullyFilledPatient()
    const { saved } = renderForm(patient)
    fireEvent.change(screen.getByLabelText(S.patient.precisionDay, { selector: 'input' }), {
      target: { value: '1995-06-03' },
    })
    fireEvent.click(screen.getByRole('button', { name: S.common.save }))
    await saved

    expect((await repos.patients.get(patient.id))?.birthDate).toBe('1995-06-03')
    expect(await lastChangedFields(patient.id)).toEqual([
      'birthDate',
      'birthDateEstimated',
      'birthDatePrecision',
    ])
  })
})
