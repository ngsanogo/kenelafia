#!/usr/bin/env node
/**
 * Shared `pnpm licenses list` plumbing for notices and check-licenses. Pin store dir and use
 * `--recursive` so workspace listings are complete; scrub stale npm_config_store_dir.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Resolve the content-addressable store the install used.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @returns {string | null}
 */
export function resolveStoreDir(env = process.env, cwd = process.cwd()) {
  if (env.PNPM_STORE && env.PNPM_STORE.trim()) return env.PNPM_STORE.trim()

  const modulesYaml = join(cwd, 'node_modules/.modules.yaml')
  if (existsSync(modulesYaml)) {
    const text = readFileSync(modulesYaml, 'utf8')
    const m = text.match(/"storeDir":\s*"([^"]+)"/)
    if (m) {
      // modules.yaml storeDir includes /vNN — pnpm store-dir is the parent path.
      return m[1].replace(/\/v\d+\/?$/, '')
    }
  }

  const local = join(cwd, '.pnpm-store')
  if (existsSync(local)) return local
  return null
}

/** Every spelling of the store setting a runner may have exported, old prefix and new. */
const STORE_ENV_KEYS = new Set([
  'npm_config_store_dir',
  'npm_config_store-dir',
  'pnpm_config_store_dir',
  'pnpm_config_store-dir',
])

/**
 * Env for `pnpm licenses`: pin the store install used; never inherit a stale
 * parent-store path from the runner.
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [cwd]
 * @returns {NodeJS.ProcessEnv}
 */
export function licensesEnv(env = process.env, cwd = process.cwd()) {
  const out = { ...env }
  for (const key of Object.keys(out)) {
    if (STORE_ENV_KEYS.has(key.toLowerCase())) delete out[key]
  }
  const store = resolveStoreDir(out, cwd)
  if (store) {
    out.pnpm_config_store_dir = store
  }
  return out
}

export class LicensesCommandError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number | null, stdout?: string, stderr?: string }} [detail]
   */
  constructor(message, detail = {}) {
    super(message)
    this.name = 'LicensesCommandError'
    this.status = detail.status ?? null
    this.stdout = detail.stdout ?? ''
    this.stderr = detail.stderr ?? ''
  }
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, run?: typeof execFileSync, prod?: boolean }} [opts]
 * @returns {string} raw JSON from `pnpm licenses list --recursive [--prod] --json`
 */
export function fetchLicensesJson(opts = {}) {
  const run = opts.run ?? execFileSync
  const cwd = opts.cwd ?? process.cwd()
  const env = licensesEnv(opts.env ?? process.env, cwd)
  // Default prod: notices document is shipped deps only.
  const prod = opts.prod ?? true
  // Without --recursive, pnpm 12 lists the root project alone at repo root.
  const args = ['licenses', 'list', '--recursive', ...(prod ? ['--prod'] : []), '--json']
  try {
    return run('pnpm', args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env,
      cwd,
      // Capture stdout/stderr on failure for actionable errors.
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    const stderr = err && typeof err === 'object' && 'stderr' in err ? String(err.stderr ?? '') : ''
    const stdout = err && typeof err === 'object' && 'stdout' in err ? String(err.stdout ?? '') : ''
    const status =
      err && typeof err === 'object' && 'status' in err
        ? /** @type {number | null} */ (err.status)
        : null
    throw new LicensesCommandError(`\`pnpm licenses list${prod ? ' --prod' : ''} --json\` failed`, {
      status,
      stdout,
      stderr,
    })
  }
}

/**
 * Validate grouped pnpm JSON (including error objects on stdout). Shared by both licence gates.
 *
 * @param {string} raw
 * @returns {Record<string, Array<{ name: string, versions?: string[], homepage?: string }>>}
 */
export function parseLicensesGrouped(raw) {
  let byLicense
  try {
    byLicense = JSON.parse(raw)
  } catch {
    throw new Error('unparseable `pnpm licenses` output')
  }

  if (!byLicense || typeof byLicense !== 'object' || Array.isArray(byLicense)) {
    throw new Error('expected a license→packages object')
  }
  if ('error' in byLicense && byLicense.error) {
    const msg =
      typeof byLicense.error === 'object' && byLicense.error && 'message' in byLicense.error
        ? String(/** @type {{ message?: string }} */ (byLicense.error).message)
        : JSON.stringify(byLicense.error)
    throw new Error(`pnpm licenses reported an error object: ${msg}`)
  }

  for (const [license, pkgs] of Object.entries(byLicense)) {
    if (!Array.isArray(pkgs)) {
      throw new Error(`license "${license}" is not a package list`)
    }
  }
  return byLicense
}

/**
 * One row per package+licence; multiple versions collapse to one row (policy is per package).
 *
 * @param {Record<string, Array<{ name: string, versions?: string[], homepage?: string }>>} grouped
 * @returns {Array<{ name: string, license: string, versions: string[], homepage?: string }>}
 */
export function flattenLicenses(grouped) {
  /** @type {Array<{ name: string, license: string, versions: string[], homepage?: string }>} */
  const out = []
  for (const [license, pkgs] of Object.entries(grouped)) {
    for (const pkg of pkgs) {
      out.push({
        name: String(pkg.name),
        license,
        versions: Array.isArray(pkg.versions) ? pkg.versions.map(String) : [],
        homepage: pkg.homepage ? String(pkg.homepage) : undefined,
      })
    }
  }
  return out
}
