// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import type { AppRuntime } from '@/app/runtime'
import { generateDek, importDek } from '@/core/keyvault'
import { nowIso, todayLocalIso } from '@/core/clock'
import { S, fmt } from '@/i18n'
import { recordConsent } from '@/repo/consent'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { mergePatients } from '@/repo/patients'
import { makeRepositories, type Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { SnisPanel } from './SnisPanel'

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'd1', userId: 'u1', role: 'ItAdmin' }
const site: SiteSingleton = {
  key: SINGLETON.site,
  siteId: ctx.siteId,
  name: 'CSCOM Test',
  codePrefix: 'CSK',
  createdAt: nowIso(),
  enrolledBy: ctx.userId,
}

let db: KenelafiaDB
let repos: Repositories
let counter = 0

beforeEach(async () => {
  db = openDb(`test-snis-panel-${counter++}`)
  const kp = new SessionKeyProvider()
  kp.setDek(await importDek(generateDek()))
  repos = makeRepositories(db, kp)
  await db.singletons.put(site)
})

afterEach(async () => {
  cleanup()
  db.close()
  await db.delete()
})

async function compute() {
  render(<SnisPanel rt={{ db, repos } as unknown as AppRuntime} site={site} />)
  fireEvent.click(screen.getByRole('button', { name: S.snis.compute }))
  await screen.findByText(S.snis.morbidityTitle)
}

/** The figure beside one of the report's labels. */
const figure = (label: string) => screen.getByText(label).nextElementSibling?.textContent

describe('SnisPanel — morbidity and the coding pack', () => {
  it('says morbidity needs the operator’s coding pack when the catalogues carry no ICD-10 code', async () => {
    await compute()
    expect(screen.getByText(S.snis.morbidityNeedsCodingPack)).toBeInTheDocument()
    // Not "no case this period": that would read as a count of zero.
    expect(screen.queryByText(S.snis.morbidityEmpty)).toBeNull()
  })
})

describe('SnisPanel — a woman seen on two records merged since', () => {
  /** One antenatal visit on each record, then the merge. Returns the record that stays. */
  async function seenOnBoth(): Promise<string> {
    const form = { family: 'Keïta', given: ['Mariam'], birthDate: '1997-05-02' }
    const kept = await repos.patients.create(form as never, ctx)
    const duplicate = await repos.patients.create(form as never, ctx)
    for (const [patientId, text] of [
      [duplicate.id, 'CPN1'],
      [kept.id, 'CPN2'],
    ]) {
      await repos.encounters.create(
        {
          patientId,
          periodStart: `${todayLocalIso()}T09:00:00.000Z`,
          status: 'finished',
          type: { text },
        } as never,
        ctx,
      )
    }
    await mergePatients(db, repos, kept.id, duplicate.id, ctx)
    return kept.id
  }

  it('counts both visits and one woman', async () => {
    await seenOnBoth()
    await compute()
    expect(figure('Contacts CPN (total)')).toBe('2')
    expect(figure('Femmes vues (dédoublonnées)')).toBe('1')
  })

  it('leaves out every visit once she refused, and counts one person left out', async () => {
    const patientId = await seenOnBoth()
    await recordConsent(db, repos, { patientId, purpose: 'quality', decision: 'deny' }, ctx)
    await compute()
    expect(figure('Contacts CPN (total)')).toBe('0')
    expect(screen.getByText(fmt(S.snis.consentExcluded, { n: 1 }))).toBeInTheDocument()
  })
})
