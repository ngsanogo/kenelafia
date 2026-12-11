#!/usr/bin/env node
/**
 * Synthetic care → extract → OMOP DDL → dbt build in a throwaway Postgres; checks counts,
 * de-identification, reader isolation, schema-name parity, and erasure propagation.
 * Needs Docker and a built workspace (`pnpm analytics:pipeline`).
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from './lib/pg.mjs'
import { omopSchemaName } from './lib/omop-schema-name.mjs'
import { composeBase, runSteps, stepsFor } from './analytics-compose.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = join(ROOT, 'analytics/quality/fixtures/care_synthetic.json')
const EXPECTED = join(ROOT, 'analytics/quality/fixtures/pipeline-expected-counts.json')
/** Same Postgres image digest as the rest of the repo. */
const POSTGRES_IMAGE =
  'postgres:18.7-alpine3.24@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71'
const DATABASE = 'kenelafia_analytics_check'

const say = (msg) => process.stdout.write(`analytics-pipeline: ${msg}\n`)

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 4).join(' ')} … exited ${r.status}`)
  return r
}

function capture(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: ${(r.stderr || r.stdout).trim()}`)
  return r.stdout.trim()
}

async function connect(url) {
  for (let attempt = 0; attempt < 60; attempt++) {
    const client = new pg.Client({ connectionString: url })
    try {
      await client.connect()
      return client
    } catch {
      await client.end().catch(() => {})
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  throw new Error('the check database never accepted a connection')
}

async function main() {
  const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'))
  const expected = JSON.parse(readFileSync(EXPECTED, 'utf8'))
  const siteId = fixture.site.id
  const schema = omopSchemaName(siteId)
  const tag = randomBytes(4).toString('hex')
  const network = `kenelafia-analytics-check-${tag}`
  const container = `kenelafia-analytics-check-pg-${tag}`
  const password = randomBytes(18).toString('base64url')
  const work = mkdtempSync(join(tmpdir(), 'kenelafia-analytics-check-'))
  const failures = []
  const check = (ok, what) => {
    say(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
    if (!ok) failures.push(what)
  }

  let client
  try {
    say(`throwaway PostgreSQL ${container} on network ${network}`)
    sh('docker', ['network', 'create', network], { stdio: 'ignore' })
    sh(
      'docker',
      [
        'run',
        '-d',
        '--name',
        container,
        '--network',
        network,
        '--network-alias',
        'postgres',
        '-e',
        'POSTGRES_USER=kenelafia',
        '-e',
        `POSTGRES_PASSWORD=${password}`,
        '-e',
        `POSTGRES_DB=${DATABASE}`,
        '-p',
        '127.0.0.1::5432',
        POSTGRES_IMAGE,
      ],
      { stdio: 'ignore' },
    )
    const port = capture('docker', ['port', container, '5432/tcp']).split('\n')[0].split(':').pop()
    const url = `postgres://kenelafia:${password}@127.0.0.1:${port}/${DATABASE}`
    client = await connect(url)

    const cliEnv = {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: url,
      SITE_ID: siteId,
      SYNC_PAYLOAD_SECRET: randomBytes(32).toString('base64url'),
      SYNC_IDENTITY_SECRET: randomBytes(32).toString('base64url'),
      SYNC_TOKEN_PEPPER: randomBytes(32).toString('base64url'),
      PERSON_SESSION_SECRET: randomBytes(32).toString('base64url'),
      OMOP_PSEUDONYM_SECRET: randomBytes(32).toString('base64url'),
    }
    say('workspace packages the sync-api CLIs load')
    sh('pnpm', [
      'exec',
      'turbo',
      'run',
      'build',
      '--filter=@kenelafia/sync-api^...',
      '--output-logs=errors-only',
    ])
    say('sync-api migrations')
    sh('pnpm', ['--filter', '@kenelafia/sync-api', 'migrate'], { env: cliEnv })
    say('synthetic facility, sealed as the care store holds it')
    sh('pnpm', ['--filter', '@kenelafia/sync-api', 'analytics:seed-synthetic', FIXTURE], { env: cliEnv })
    say('extract')
    sh('pnpm', ['--filter', '@kenelafia/sync-api', 'analytics:extract'], { env: cliEnv })

    const derived = (await client.query('SELECT ops_extract.omop_schema_name($1) AS s', [siteId]))
      .rows[0].s
    check(derived === schema, `the database derives the schema name the tooling does (${schema})`)

    const envFile = join(work, 'analytics.env')
    writeFileSync(
      envFile,
      [
        `ANALYTICS_NETWORK=${network}`,
        'ANALYTICS_DB_HOST=postgres',
        'ANALYTICS_DB_PORT=5432',
        `ANALYTICS_DB_NAME=${DATABASE}`,
        'ANALYTICS_DB_USER=kenelafia',
        `ANALYTICS_DB_PASSWORD=${password}`,
        '',
      ].join('\n'),
    )
    say('CDM DDL, reader role, dbt build')
    const status = runSteps(stepsFor(['all'], { siteId, schema }), {
      base: composeBase({ root: ROOT, envFile, project: 'kenelafia-analytics-check' }),
      env: { ...process.env, SITE_ID: siteId, OMOP_SCHEMA: schema },
      cwd: ROOT,
    })
    check(status === 0, 'the DDL applies and dbt builds every model and passes every data test')
    if (status !== 0) return failures

    for (const [table, n] of Object.entries(expected.tables)) {
      const got = Number(
        (await client.query(`SELECT count(*) AS n FROM "${schema}"."${table}"`)).rows[0].n,
      )
      check(got === n, `${table}: ${got} row(s), expected ${n}`)
    }
    for (const [table, n] of Object.entries(expected.resolvedConcepts)) {
      const column = table === 'drug_exposure' ? 'drug_concept_id' : `${table}_concept_id`
      const got = Number(
        (await client.query(`SELECT count(*) AS n FROM "${schema}"."${table}" WHERE ${column} <> 0`))
          .rows[0].n,
      )
      check(got === n, `${table}: ${got} row(s) mapped to a concept, expected ${n}`)
    }

    const landing = JSON.stringify(
      (
        await client.query('SELECT payload, person_key FROM ops_extract.entities WHERE site_id = $1', [
          siteId,
        ])
      ).rows,
    )
    const tables = (
      await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
        [schema],
      )
    ).rows.map((r) => r.table_name)
    let analytic = ''
    for (const t of tables) {
      analytic += JSON.stringify((await client.query(`SELECT * FROM "${schema}"."${t}"`)).rows)
    }
    for (const marker of fixture.identityMarkers) {
      check(
        !landing.includes(marker) && !analytic.includes(marker),
        `no landing or OMOP row carries "${marker}"`,
      )
    }
    for (const e of fixture.entities.filter((x) => x.type === 'Patient')) {
      check(
        !analytic.includes(e.id),
        `the analytic schema never carries the care UUID of patient ${e.id.slice(-2)}`,
      )
    }

    const reader = `${schema}_reader`
    await client.query(`SET ROLE "${reader}"`)
    const canRead = await client.query(`SELECT count(*) AS n FROM "${schema}".person`).then(
      () => true,
      () => false,
    )
    const reads = async (sql) =>
      client.query(sql).then(
        () => true,
        () => false,
      )
    const landingLeaks = await reads('SELECT 1 FROM ops_extract.entities LIMIT 1')
    const careLeaks = await reads('SELECT 1 FROM public.entities LIMIT 1')
    await client.query('RESET ROLE')
    check(canRead, `${reader} reads its analytic schema`)
    check(!landingLeaks, `${reader} cannot read the landing zone`)
    check(!careLeaks, `${reader} cannot read the care store`)

    // Erasure trigger must drop the person from landing and OMOP together.
    const erased = fixture.entities.find((x) => x.type === 'Patient').id
    await client.query(
      'INSERT INTO entity_purges (site_id, entity_type, entity_id) VALUES ($1, $2, $3)',
      [siteId, 'Patient', erased],
    )
    const persons = Number(
      (await client.query(`SELECT count(*) AS n FROM "${schema}".person`)).rows[0].n,
    )
    check(
      persons === expected.tables.person - 1,
      `an erasure takes the person out of the analytic schema (${persons} left)`,
    )
    const facts = Number(
      (
        await client.query(
          `SELECT count(*) AS n FROM "${schema}".observation o
            WHERE NOT EXISTS (SELECT 1 FROM "${schema}".person p WHERE p.person_id = o.person_id)`,
        )
      ).rows[0].n,
    )
    check(facts === 0, 'no fact of the erased person is left behind')
    return failures
  } finally {
    await client?.end().catch(() => {})
    spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' })
    spawnSync('docker', ['network', 'rm', network], { stdio: 'ignore' })
    rmSync(work, { recursive: true, force: true })
  }
}

main().then(
  (failures) => {
    if (failures.length > 0) {
      process.stderr.write(`analytics-pipeline: ${failures.length} check(s) failed\n`)
      process.exit(1)
    }
    say('every check held')
  },
  (err) => {
    process.stderr.write(`analytics-pipeline: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  },
)
