// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { createRuntime, type AppRuntime } from './runtime'
import { enroll } from '@/auth/enrollment'
import { authenticate } from '@/auth/session'
import { emitSyncApplied } from '@/sync/syncApplied'
import { followPeerCharts } from './peerCharts'

const runtimes: AppRuntime[] = []
let counter = 0

afterEach(async () => {
  for (const rt of runtimes.splice(0)) {
    rt.db.close()
    await Dexie.delete(rt.db.name)
  }
})

describe('followPeerCharts', () => {
  it('puts a chart another workstation registered into search once a pull applies it', async () => {
    const rt = await createRuntime(`peer-charts-${counter++}`)
    runtimes.push(rt)
    const { site } = await enroll(rt, {
      siteName: 'Cabinet',
      codePrefix: 'CAB',
      userName: 'Dr Test',
      username: 'dtest',
      role: 'ItAdmin',
      password: 'SecurePass2024!',
    })
    const auth = await authenticate(rt, site, 'dtest', 'SecurePass2024!')
    rt.keyProvider.setDek(auth!.session.dek)
    rt.readGuard.set({ kind: 'session', ctx: { role: 'ItAdmin' } })
    rt.patientIndex.replaceAll([])
    const stop = followPeerCharts(rt)

    // What a pull does: the row lands in the local store, then the engine says peer rows applied.
    const arrived = await rt.repos.patients.create(
      {
        family: 'Dembélé',
        given: ['Salimata'],
        gender: 'female',
        birthDate: '1994-03-02',
        birthDatePrecision: 'day',
        birthDateEstimated: false,
      },
      auth!.session.ctx,
    )
    expect(rt.patientIndex.all().map((p) => p.id)).not.toContain(arrived.id)
    emitSyncApplied()

    await expect.poll(() => rt.patientIndex.all().map((p) => p.id)).toContain(arrived.id)
    stop()
  })
})
