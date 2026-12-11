import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { makeRepositories, type Repositories } from './repositories'
import { SessionKeyProvider } from './keyProvider'
import { generateDek, importDek } from '@/core/keyvault'
import type { WriteContext } from './repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { prescribe, verifyPrescriptionSeal, signablePrescription } from './prescriptions'
import { sealContent, verifySeal } from './documentSeal'
import { MEDICATION_CATALOG } from '@kenelafia/domain/prescriptionCatalog'

/** The prescription is the most-forged clinical document; these tests pin its seal. */

let db: KenelafiaDB
let repos: Repositories
let counter = 0
let patientId: string

// Assigned in `beforeEach` from the created user, so `signatoryName` resolves a real profile
// instead of falling back to the raw id — which would leave the attribution half of the seal untested.
let ctx: WriteContext

async function seedSite() {
  const site: SiteSingleton = {
    key: SINGLETON.site,
    siteId: ctx.siteId,
    name: 'Sceaux',
    codePrefix: 'SCL',
    createdAt: nowIso(),
    enrolledBy: ctx.userId,
  }
  await db.singletons.put(site)
}

/** A real formulary drug, so the tests do not pin draft catalogue codes. */
const DRUG = MEDICATION_CATALOG[0]

beforeEach(async () => {
  db = openDb(`test-seal-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  const bootstrapCtx: WriteContext = {
    siteId: 'site-1',
    deviceId: 'device-1',
    userId: 'bootstrap',
    role: 'ItAdmin',
  }
  const user = await repos.users.create(
    { name: 'Dr Diarra', username: 'ddiarra', role: 'ItAdmin' } as never,
    bootstrapCtx,
  )
  ctx = { ...bootstrapCtx, userId: user.id }
  await seedSite()
  const p = await repos.patients.create(
    {
      family: 'Bagayoko',
      given: ['Bakary'],
      gender: 'male',
      birthDate: '1975-02-02',
      birthDatePrecision: 'day',
      birthDateEstimated: false,
    },
    ctx,
  )
  patientId = p.id
})
afterEach(async () => {
  await db.delete()
})

describe('sealContent / verifySeal', () => {
  it('binds who, when and a fingerprint of the content', async () => {
    const seal = await sealContent(repos, ctx, { a: 1, b: 'x' })
    expect(seal.signatoryId).toBe(ctx.userId)
    expect(seal.signatoryRole).toBe('ItAdmin')
    expect(seal.contentHash).toMatch(/^[0-9a-f]{64}$/)
    expect(await verifySeal(seal, { a: 1, b: 'x' })).toBe(true)
  })

  it('is INSENSITIVE to key order — the hash is over canonical content', async () => {
    // Otherwise a round-trip through JSON would break every seal for no reason.
    const seal = await sealContent(repos, ctx, { a: 1, b: 'x' })
    expect(await verifySeal(seal, { b: 'x', a: 1 })).toBe(true)
  })

  it('detects any alteration of the sealed content', async () => {
    const seal = await sealContent(repos, ctx, { a: 1, b: 'x' })
    expect(await verifySeal(seal, { a: 2, b: 'x' })).toBe(false)
  })

  it('reports an ABSENT seal as unverified, without throwing', async () => {
    // "Unsealed" and "altered" are different facts; conflating them would make every legacy record
    // look forged.
    expect(await verifySeal(undefined, { a: 1 })).toBe(false)
  })
})

describe('prescription seal', () => {
  it('seals the prescription at issue and verifies', async () => {
    const rx = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: [
          {
            code: DRUG.code,
            label: `${DRUG.dci} ${DRUG.strength ?? ''}`.trim(),
            dosage: '1 cp',
            frequency: '2/j',
          },
        ],
      },
      ctx,
    )
    expect(rx.seal).toBeDefined()
    expect(rx.seal?.signatoryName).toBe('Dr Diarra')
    expect(await verifyPrescriptionSeal(rx)).toBe(true)
  })

  it('DETECTS a prescribed line altered after issue', async () => {
    const rx = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: [
          {
            code: DRUG.code,
            label: `${DRUG.dci} ${DRUG.strength ?? ''}`.trim(),
            dosage: '1 cp',
            frequency: '2/j',
          },
        ],
      },
      ctx,
    )
    // The exact forgery this seal exists to catch: the dose is doubled after the fact.
    const tampered = {
      ...rx,
      lines: rx.lines.map((l) => ({ ...l, dosage: '4 cp' })),
    }
    expect(await verifyPrescriptionSeal(tampered)).toBe(false)
  })

  it('is NOT broken by cancelling or dispensing', async () => {
    // Those are legitimate later acts by other people; sealing them in would make the pharmacy's
    // normal work look like tampering.
    const rx = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: [
          {
            code: DRUG.code,
            label: `${DRUG.dci} ${DRUG.strength ?? ''}`.trim(),
            dosage: '1 cp',
            frequency: '2/j',
          },
        ],
      },
      ctx,
    )
    const later = {
      ...rx,
      status: 'cancelled' as const,
      lines: rx.lines.map((l) => ({ ...l, dispensedQuantity: 10 })),
    }
    expect(await verifyPrescriptionSeal(later)).toBe(true)
  })

  it('DETECTS a structured dose altered after issue', async () => {
    const rx = await prescribe(
      db,
      repos,
      {
        patientId,
        lines: [
          {
            code: DRUG.code,
            label: `${DRUG.dci} ${DRUG.strength ?? ''}`.trim(),
            dosage: '1 cp',
            dose: { amount: 1, unit: 'unit', timesPerDay: 2 },
          },
        ],
      },
      ctx,
    )
    expect(await verifyPrescriptionSeal(rx)).toBe(true)
    const tampered = {
      ...rx,
      lines: rx.lines.map((l) => ({ ...l, dose: { amount: 1, unit: 'unit' as const, timesPerDay: 4 } })),
    }
    expect(await verifyPrescriptionSeal(tampered)).toBe(false)
  })

  it('projects a line without a structured dose exactly as before it existed', () => {
    // Every prescription already issued was sealed over this shape: a new key, even null, would
    // break all their seals.
    const projected = signablePrescription({
      patientId,
      prescriberId: ctx.userId,
      prescribedAt: '2026-07-22T09:00:00.000Z',
      lines: [{ label: 'X', dosage: '1' }],
    })
    expect(Object.keys((projected.lines as Record<string, unknown>[])[0]).sort()).toEqual(
      [
        'asNeeded',
        'code',
        'dci',
        'dosage',
        'durationDays',
        'frequency',
        'instructions',
        'label',
        'quantity',
        'route',
        'strength',
      ].sort(),
    )
  })

  it('excludes status and dispensing from the signable projection', () => {
    const projected = signablePrescription({
      patientId,
      prescriberId: ctx.userId,
      prescribedAt: '2026-07-22T09:00:00.000Z',
      lines: [{ label: 'X', dosage: '1', dispensedQuantity: 5 }],
    })
    expect(JSON.stringify(projected)).not.toContain('dispensedQuantity')
    expect(JSON.stringify(projected)).not.toContain('status')
  })
})
