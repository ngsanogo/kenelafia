import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from '@/repo/repository'
import {
  archivePrescriptionTemplate,
  listPrescriptionTemplates,
  savePrescriptionTemplate,
  TemplateInputError,
} from './prescriptionTemplates'

let dbCounter = 0
let db: KenelafiaDB
let repos: Repositories
let dbName: string

const doctor: WriteContext = { siteId: 'site-1', deviceId: 'd1', userId: 'doctor-1', role: 'Physician' }
const midwife: WriteContext = { ...doctor, userId: 'midwife-1', role: 'Midwife' }
const secretary: WriteContext = { ...doctor, userId: 'desk-1', role: 'MedicalSecretary' }

const malaria = [
  {
    label: 'Artéméther-luméfantrine 20/120 mg',
    dosage: '4 cp matin et soir',
    durationDays: 3,
    dispensedQuantity: 24,
  },
  { label: 'Paracétamol 500 mg', dosage: '1 cp x3/j si fièvre', asNeeded: true },
]

beforeEach(async () => {
  dbName = `test-rx-templates-${dbCounter++}`
  db = openDb(dbName)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, keys)
})

afterEach(async () => {
  db.close()
  await Dexie.delete(dbName)
})

describe('prescription templates', () => {
  it('keeps what was prescribed under a name, never what was dispensed', async () => {
    const saved = await savePrescriptionTemplate(
      repos,
      { name: ' Paludisme simple ', lines: malaria, shared: false },
      doctor,
    )
    expect(saved).toMatchObject({
      name: 'Paludisme simple',
      ownerId: 'doctor-1',
      shared: false,
      active: true,
    })
    expect(saved.lines[0]).not.toHaveProperty('dispensedQuantity')
    expect(saved.lines.map((l) => l.label)).toEqual(malaria.map((l) => l.label))
  })

  it('offers a prescriber their own templates and the shared ones, by name', async () => {
    await savePrescriptionTemplate(repos, { name: 'Zinc enfant', lines: malaria, shared: false }, doctor)
    await savePrescriptionTemplate(
      repos,
      { name: 'Anémie grossesse', lines: malaria, shared: true },
      midwife,
    )
    await savePrescriptionTemplate(repos, { name: 'Brouillon', lines: malaria, shared: false }, midwife)

    expect((await listPrescriptionTemplates(repos, 'doctor-1')).map((t) => t.name)).toEqual([
      'Anémie grossesse',
      'Zinc enfant',
    ])
    expect((await listPrescriptionTemplates(repos, 'midwife-1')).map((t) => t.name)).toEqual([
      'Anémie grossesse',
      'Brouillon',
    ])
  })

  it('lets only its owner archive a template, and archived ones are no longer offered', async () => {
    const shared = await savePrescriptionTemplate(
      repos,
      { name: 'Anémie grossesse', lines: malaria, shared: true },
      midwife,
    )
    await expect(archivePrescriptionTemplate(repos, shared.id, doctor)).rejects.toThrow(
      TemplateInputError,
    )
    await archivePrescriptionTemplate(repos, shared.id, midwife)
    expect(await listPrescriptionTemplates(repos, 'doctor-1')).toEqual([])
  })

  it('refuses a template without a name or without a complete line, and a role that may not prescribe', async () => {
    await expect(
      savePrescriptionTemplate(repos, { name: ' ', lines: malaria, shared: false }, doctor),
    ).rejects.toThrow(TemplateInputError)
    await expect(
      savePrescriptionTemplate(
        repos,
        { name: 'Vide', lines: [{ label: 'Paracétamol', dosage: ' ' }], shared: false },
        doctor,
      ),
    ).rejects.toThrow(TemplateInputError)
    await expect(
      savePrescriptionTemplate(repos, { name: 'Accueil', lines: malaria, shared: false }, secretary),
    ).rejects.toThrow(/prescription:write/)
  })
})
