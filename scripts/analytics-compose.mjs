#!/usr/bin/env node
/**
 * Single entry for analytics/docker-compose.yml: every Compose flag is explicit (no defaults).
 * Env file: ANALYTICS_ENV_FILE or analytics/.env; missing file refuses. Landing data comes from
 * sync-api extract first — this script never sees facility secrets.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { omopSchemaName } from './lib/omop-schema-name.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ANALYTICS_PROJECT = 'kenelafia-analytics'

/**
 * @param {{ root: string, envFile: string, project?: string }} o
 * @returns {string[]} the `docker` argv prefix every step starts with
 */
export function composeBase({ root, envFile, project = ANALYTICS_PROJECT }) {
  return [
    'compose',
    '--project-name',
    project,
    '--project-directory',
    resolve(root, 'analytics'),
    '--file',
    resolve(root, 'analytics/docker-compose.yml'),
    '--env-file',
    envFile,
  ]
}

/**
 * `--build` every step so the image matches this checkout, not a stale local tag.
 *
 * @param {string[]} args the CLI arguments (`ddl`, `dbt compile|run|build`, `all`)
 * @param {{ siteId: string, schema: string }} site
 * @returns {string[][]}
 */
export function stepsFor(args, { siteId, schema }) {
  const vars = JSON.stringify({ site_id: siteId, omop_schema: schema })
  const ddl = ['run', '--rm', '--build', 'omop-ddl']
  const dbt = (sub) => ['run', '--rm', '--build', 'dbt', sub, '--vars', vars]
  const [command, sub] = args
  if (command === 'ddl') return [ddl]
  if (command === 'dbt' && ['compile', 'run', 'build'].includes(sub)) return [dbt(sub)]
  if (command === 'all') return [ddl, dbt('build')]
  throw new Error(
    `unknown command: ${args.join(' ') || '(none)'} — use ddl | dbt compile|run|build | all`,
  )
}

/**
 * Runs every step in order; returns the first non-zero exit (later steps are not skipped).
 *
 * @param {string[][]} steps
 * @param {{ base: string[], env: NodeJS.ProcessEnv, spawn?: typeof spawnSync, cwd: string }} o
 * @returns {number}
 */
export function runSteps(steps, { base, env, spawn = spawnSync, cwd }) {
  for (const step of steps) {
    const r = spawn('docker', [...base, ...step], { cwd, env, stdio: 'inherit' })
    if (r.error) throw r.error
    if (r.status !== 0) return r.status ?? 1
  }
  return 0
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} env
 * @param {{ root?: string, spawn?: typeof spawnSync }} [o]
 * @returns {number}
 */
export function main(argv, env, { root = ROOT, spawn = spawnSync } = {}) {
  const siteId = env.SITE_ID?.trim()
  if (!siteId) {
    process.stderr.write('SITE_ID is required: the analytic schema is built one site at a time.\n')
    return 1
  }
  const schema = omopSchemaName(siteId)
  const steps = stepsFor(argv, { siteId, schema })
  const envFile = resolve(root, env.ANALYTICS_ENV_FILE?.trim() || 'analytics/.env')
  if (!existsSync(envFile)) {
    process.stderr.write(
      `${envFile} is missing: copy analytics/.env.example and fill it in, or set ANALYTICS_ENV_FILE.\n`,
    )
    return 1
  }
  return runSteps(steps, {
    base: composeBase({ root, envFile }),
    // One OMOP_SCHEMA for DDL and dbt.
    env: { ...env, SITE_ID: siteId, OMOP_SCHEMA: schema },
    spawn,
    cwd: root,
  })
}

if (resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1] ?? '')) {
  try {
    process.exit(main(process.argv.slice(2), process.env))
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
}
