#!/usr/bin/env node
/**
 * Seed a SYNTHETIC facility into a throwaway DB, sealed like care (identity vault + entities stub),
 * so `scripts/analytics-pipeline-check.mjs` exercises the real extract including vault rejoin.
 *
 *   DATABASE_URL=…/<name>_check pnpm --filter @kenelafia/sync-api analytics:seed-synthetic <fixture.json>
 *
 * Refuses production and any DB whose name is not `*_check` / `*_test` — never write where real patients live.
 */
import '@kenelafia/config/env/load'
import { readFileSync } from 'node:fs'
import { asTenant, createPool, databaseUrl, withTransaction } from '../db/db.js'
import { isProductionRuntime, requireIdentityKeyring, requirePayloadKeyring } from '../config.js'
import { encryptPayload } from '../crypto/payloadCrypto.js'
import { partitionAndStorePatientIdentity } from '../crypto/identityVault.js'

interface Fixture {
  site: { id: string; name: string; codePrefix: string }
  entities: { type: string; id: string; payload: Record<string, unknown> }[]
}

async function main(): Promise<number> {
  const file = process.argv[2]
  if (!file) {
    process.stderr.write('usage: seedSyntheticCli.ts <fixture.json>\n')
    return 1
  }
  if (isProductionRuntime()) {
    process.stderr.write('NODE_ENV=production: the synthetic seed never runs there.\n')
    return 1
  }
  const name = new URL(databaseUrl()).pathname.replace(/^\//, '')
  if (!/_(check|test)$/.test(name)) {
    process.stderr.write(
      `refusing database "${name}": the synthetic seed writes only into a database named *_check or *_test.\n`,
    )
    return 1
  }
  const fixture = JSON.parse(readFileSync(file, 'utf8')) as Fixture
  const keyring = requirePayloadKeyring()
  const identityKeyring = requireIdentityKeyring()
  const pool = createPool()
  try {
    await withTransaction(pool, async (client) => {
      // Site row is the owner's; records go in as the tenant, like a sync push.
      await client.query(
        `INSERT INTO sites (id, name, code_prefix) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
        [fixture.site.id, fixture.site.name, fixture.site.codePrefix],
      )
      await asTenant(client, fixture.site.id, async (tenant) => {
        for (const e of fixture.entities) {
          const subject = e.type === 'Patient' ? e.id : ((e.payload.patientId as string) ?? null)
          const record = { id: e.id, kind: e.type, ...e.payload }
          const stored =
            e.type === 'Patient'
              ? await partitionAndStorePatientIdentity(
                  tenant,
                  fixture.site.id,
                  e.id,
                  record,
                  identityKeyring,
                )
              : record
          const sealed = encryptPayload(keyring, fixture.site.id, stored)
          await tenant.query(
            `INSERT INTO entities (id, site_id, entity_type, payload, version, updated_at_hlc, subject_id)
             VALUES ($1, $2, $3, $4, 1, $5, $6)
             ON CONFLICT (site_id, entity_type, id) DO UPDATE SET payload = EXCLUDED.payload`,
            [e.id, fixture.site.id, e.type, JSON.stringify(sealed), `synthetic-${e.id}`, subject],
          )
        }
      })
    })
    process.stdout.write(`${JSON.stringify({ seeded: fixture.entities.length })}\n`)
    return 0
  } finally {
    await pool.end()
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  },
)
