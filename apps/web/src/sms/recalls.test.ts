// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Dexie from 'dexie'
import type { RecallResult } from '@kenelafia/api-contract'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { generateDek, importDek } from '@/core/keyvault'
import { openDb, type KenelafiaDB } from '@/repo/db/schema'
import { SessionKeyProvider } from '@/repo/keyProvider'
import { makeRepositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { recentlyContactedKeys } from '@/repo/contactAttempt'
import { RecallsRefused, recallDueCode, sendRecalls } from './recalls'

const ctx: WriteContext = { siteId: 'site-1', deviceId: 'd1', userId: 'u1', role: 'MedicalSecretary' }
const session = { ctx } as Session
const AWA = '11111111-1111-4111-8111-111111111111'
const FANTA = '22222222-2222-4222-8222-222222222222'

let counter = 0
let db: KenelafiaDB
let rt: AppRuntime

beforeEach(async () => {
  db = openDb(`test-recalls-${counter++}`)
  const keys = new SessionKeyProvider()
  keys.setDek(await importDek(generateDek()))
  rt = { db, repos: makeRepositories(db, keys) } as AppRuntime
})

afterEach(async () => {
  vi.unstubAllGlobals()
  db.close()
  await Dexie.delete(db.name)
})

/** The server, answering the recall request with `results`, or refusing it with `code`. */
function server(answer: { results: RecallResult[] } | { status: number; code: string }) {
  const requests: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)))
      return 'results' in answer
        ? new Response(JSON.stringify(answer), { status: 200 })
        : new Response(JSON.stringify({ code: answer.code }), { status: answer.status })
    }),
  )
  return requests
}

describe('recalls texted from the worklist', () => {
  it('records a contact attempt for each patient texted, and none for one who was not', async () => {
    const requests = server({
      results: [
        { patientId: AWA, dueCode: 'cpn:enrolment-1', outcome: 'planned' },
        { patientId: FANTA, dueCode: 'vax:PENTA:2', outcome: 'no_consent' },
      ],
    })
    const items = [
      { patientId: AWA, dueCode: 'cpn:enrolment-1' },
      { patientId: FANTA, dueCode: 'vax:PENTA:2' },
    ]

    const results = await sendRecalls(rt, session, 'site-1', items)

    expect(requests).toEqual([{ recalls: items }])
    expect(results.map((r) => r.outcome)).toEqual(['planned', 'no_consent'])
    const contacted = await recentlyContactedKeys(db, '2000-01-01T00:00:00.000Z')
    expect([...contacted]).toEqual([`${AWA}|cpn:enrolment-1`])
    const [attempt] = await rt.repos.contactAttempts.listActive()
    expect(attempt).toMatchObject({ channel: 'sms', outcome: 'message-left' })
  })

  it('names the server’s refusal, and records nothing', async () => {
    server({ status: 409, code: 'sms.unavailable' })

    await expect(
      sendRecalls(rt, session, 'site-1', [{ patientId: AWA, dueCode: 'cpn:enrolment-1' }]),
    ).rejects.toEqual(new RecallsRefused('sms.unavailable'))
    expect(await rt.repos.contactAttempts.listActive()).toEqual([])
  })

  it('spells a recall key with the characters the server reads', () => {
    expect(recallDueCode('vax', 'VPO bOPV', 3)).toBe('vax:VPO_bOPV:3')
    expect(recallDueCode('cpn', '33333333-3333-4333-8333-333333333333')).toBe(
      'cpn:33333333-3333-4333-8333-333333333333',
    )
  })
})
