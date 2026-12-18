/**
 * A workstation for the restore drill (`scripts/restore-drill.sh`): the product's own sync code in
 * Node, signed in to the drill's demo facility as its administrator. It stays up while the drill
 * loses and restores the server, so it remembers what the server acknowledged before, as a real
 * one does, and answers the drill one step at a time on a loopback port:
 *
 *   /ready                 signed in
 *   /record?family=…       records a patient, syncs, answers the patient's id
 *   /holds?id=…            whether the server holds that patient: `yes` or `no`
 *   /sync                  one cycle: `ok`, or the divergence that stopped it (`rollback`, …)
 *   /send-back             after a rollback: sends back what the server had acknowledged, syncs,
 *                          answers how many changes went back
 *
 * Environment: SYNC_API_URL, RESTORE_WORKSTATION_PORT, DEMO_FACILITY_ID,
 * DEMO_FACILITY_ADMIN_USERNAME, DEMO_FACILITY_ADMIN_PASSWORD.
 */
import 'fake-indexeddb/auto'
import { createServer } from 'node:http'
import { isRole } from '@kenelafia/api-contract'
import { SINGLETON, type SiteSingleton } from '@kenelafia/domain/identity'
import { nowIso } from '@/core/clock'
import { openDb } from '../src/repo/db/schema.js'
import { makeRepositories } from '../src/repo/repositories.js'
import { syncNow } from '../src/sync/syncNow.js'
import { ServerDivergenceError, resumeAfterServerRollback } from '../src/sync/serverIdentity.js'
import {
  cliKeyProvider,
  cliSignIn,
  ensureBootstrapAuthor,
  syncApiOrigin,
  syncApiUrl,
  syncFetch,
} from './syncApiCli.js'

function required(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

/** The edge routes to the server only once it has seen its container: a minute at most. */
async function waitForServer(): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const res = await syncFetch(syncApiUrl('/api/v1/health')).catch(() => null)
    if (res?.ok) return
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  throw new Error('the server never answered through the edge')
}

async function main(): Promise<void> {
  const port = Number(required('RESTORE_WORKSTATION_PORT'))
  await waitForServer()
  const deviceId = crypto.randomUUID()
  const signedIn = await cliSignIn({
    siteId: required('DEMO_FACILITY_ID'),
    username: required('DEMO_FACILITY_ADMIN_USERNAME'),
    password: required('DEMO_FACILITY_ADMIN_PASSWORD'),
    deviceId,
    deviceLabel: 'Restore drill',
  })
  const { site, user } = signedIn
  if (!isRole(user.role)) throw new Error('the server answered an unknown role')

  const db = openDb(`restore-workstation-${deviceId}`)
  const keyProvider = await cliKeyProvider()
  const repos = makeRepositories(db, keyProvider)
  await db.singletons.put({
    key: SINGLETON.device,
    deviceId,
    createdAt: nowIso(),
    label: 'Restore drill',
  })
  await db.singletons.put({
    key: SINGLETON.site,
    siteId: site.siteId,
    name: site.name,
    codePrefix: site.codePrefix,
    createdAt: nowIso(),
    enrolledBy: user.userId,
  } satisfies SiteSingleton)
  const ctx = { siteId: site.siteId, deviceId, userId: user.userId, role: user.role }
  // The server takes a change only from an author it holds: the administrator's record goes first.
  await ensureBootstrapAuthor(repos, ctx, { name: user.name, username: user.username })
  const opts = {
    baseUrl: syncApiOrigin,
    token: signedIn.deviceToken,
    personSession: signedIn.personSession,
    keyProvider,
  }
  const sync = () => syncNow(db, site.siteId, deviceId, opts)

  const steps: Record<string, (query: URLSearchParams) => Promise<string>> = {
    '/ready': () => Promise.resolve('ready'),
    '/record': async (query) => {
      const patient = await repos.patients.create(
        {
          family: query.get('family') ?? 'EXERCICE',
          given: ['Exercice'],
          gender: 'female',
          birthDate: '1990-01-01',
          birthDatePrecision: 'day',
          birthDateEstimated: false,
        },
        ctx,
      )
      const report = await sync()
      if (report.push.acked < 1) {
        const { pushed, errors, review, skipped } = report.push
        throw new Error(
          `the server acknowledged nothing (pushed ${pushed}, errors ${errors}, review ${review}, skipped ${skipped})`,
        )
      }
      return patient.id
    },
    '/holds': async (query) => {
      const res = await syncFetch(syncApiUrl('/api/v1/sync/entities/Patient'), {
        headers: { Authorization: `Bearer ${opts.token}`, 'X-Person-Session': opts.personSession },
      })
      if (!res.ok) throw new Error(`the server answered ${res.status} to a read`)
      const { entities } = (await res.json()) as { entities: { id: string }[] }
      return entities.some((e) => e.id === query.get('id')) ? 'yes' : 'no'
    },
    '/sync': async () => {
      try {
        await sync()
        return 'ok'
      } catch (err) {
        if (err instanceof ServerDivergenceError) return err.verdict
        throw err
      }
    },
    '/send-back': async () => {
      const { resent } = await resumeAfterServerRollback(db, opts)
      await sync()
      return String(resent)
    },
  }

  createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const step = steps[url.pathname]
    if (!step) {
      res.writeHead(404).end('unknown step\n')
      return
    }
    step(url.searchParams).then(
      (answer) => res.writeHead(200, { 'Content-Type': 'text/plain' }).end(`${answer}\n`),
      (err: unknown) => {
        // The drill names the step that failed; the request is not written to the log.
        const message = err instanceof Error ? err.message : String(err)
        console.error('restore-workstation:', message)
        res.writeHead(500, { 'Content-Type': 'text/plain' }).end(`${message}\n`)
      },
    )
  }).listen(port, '127.0.0.1')
}

main().catch((err: unknown) => {
  console.error('restore-workstation:', err instanceof Error ? err.message : err)
  process.exit(1)
})
