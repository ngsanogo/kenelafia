/**
 * Load monorepo root `.env` into process.env (same file as Vite `envDir`).
 * Skips keys already set. No-op outside the monorepo (e.g. production image).
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * @param {string} line
 * @returns {{ key: string, value: string } | null}
 */
export function parseEnvLine(line) {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return null
  const eq = trimmed.indexOf('=')
  if (eq <= 0) return null
  const key = trimmed.slice(0, eq).trim()
  let value = trimmed.slice(eq + 1).trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    value = value.slice(1, -1)
  }
  return { key, value }
}

/**
 * Walk upward from `startDir` until `pnpm-workspace.yaml` is found.
 * @param {string} startDir
 * @returns {string | null}
 */
export function findMonorepoRoot(startDir) {
  let dir = startDir
  for (;;) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * @param {string | URL} from
 * @returns {string} absolute directory to start the monorepo walk
 */
function startDirFrom(from) {
  if (typeof from === 'string' && !from.startsWith('file:')) {
    return dirname(resolve(from))
  }
  return dirname(fileURLToPath(from))
}

/**
 * @param {string | URL} [fromFileUrl] — defaults to this module (stable in workspace + Docker)
 */
export function loadRootEnv(fromFileUrl = import.meta.url) {
  const root = findMonorepoRoot(startDirFrom(fromFileUrl))
  if (!root) return
  const envPath = resolve(root, '.env')
  if (!existsSync(envPath)) return
  const text = readFileSync(envPath, 'utf8')
  for (const line of text.split('\n')) {
    const parsed = parseEnvLine(line)
    if (!parsed || process.env[parsed.key] !== undefined) continue
    process.env[parsed.key] = parsed.value
  }
}
