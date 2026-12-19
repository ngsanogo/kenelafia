#!/usr/bin/env node
/**
 * Operator preflight for a production-like env file (gate B).
 *
 * Checks engineering-verifiable misconfigurations only — never clinical/legal signatures.
 * Exit 0 when clean; print findings and exit 1 otherwise.
 *
 * Usage:
 *   node scripts/check-prod-env.mjs [.env.prod]
 *   CHECK_PROD_ENV_FILE=/path/to/.env node scripts/check-prod-env.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { ROOT, isEntryPoint } from './lib/entry.mjs'

const LABEL = 'check-prod-env'

/** @param {string} text */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

/**
 * @param {Record<string, string>} env
 * @returns {string[]}
 */
export function inspectProdEnv(env) {
  const findings = []
  const get = (k) => env[k]?.trim() ?? ''

  if (get('SYNC_ACCEPT_DEMO_SECRETS') === 'true') {
    findings.push('SYNC_ACCEPT_DEMO_SECRETS=true is refused on a patient-facing host.')
  }
  if (get('VITE_ALLOW_DRAFT_CONTENT') === 'true') {
    findings.push('VITE_ALLOW_DRAFT_CONTENT=true must not ship on a patient-facing web image.')
  }
  if (get('VITE_DEMO_BOOTSTRAP') === 'true') {
    findings.push('VITE_DEMO_BOOTSTRAP=true is a demo stack switch.')
  }
  if (get('VITE_DISABLE_CLINICAL_SAFETY') === 'false') {
    findings.push(
      'VITE_DISABLE_CLINICAL_SAFETY=false turns unvalidated decision support on. It ships only with a clinician sign-off, not as a silent production env.',
    )
  }
  if (get('VITE_E2E_ENROLLMENT') === 'true') {
    findings.push('VITE_E2E_ENROLLMENT=true is an end-to-end test switch.')
  }
  if (get('PUBLIC_DIRECTORY_SHOWCASE') === 'true') {
    findings.push('PUBLIC_DIRECTORY_SHOWCASE=true seeds fictional public-directory facilities.')
  }

  const cors = get('CORS_ORIGIN')
  if (!cors) findings.push('CORS_ORIGIN must name the deployment origin(s).')
  else if (cors === '*' || cors.split(',').some((o) => o.trim() === '*')) {
    findings.push('CORS_ORIGIN must not be "*".')
  }

  const mfa = get('PLATFORM_OPERATOR_MFA_REQUIRED').toLowerCase()
  if (mfa === 'false' || mfa === '0' || mfa === 'off' || mfa === 'no') {
    findings.push('PLATFORM_OPERATOR_MFA_REQUIRED is off — refuse on production (leave unset or true).')
  }

  for (const key of [
    'PLATFORM_OPERATOR_PASSWORD',
    'SYNC_PAYLOAD_SECRET',
    'SYNC_IDENTITY_SECRET',
    'PERSON_SESSION_SECRET',
    'SYNC_TOKEN_PEPPER',
    'S3_SSE_MASTER_KEY',
    'BACKUP_ENCRYPT_PASSPHRASE',
    'POSTGRES_PASSWORD',
  ]) {
    const v = get(key)
    if (!v) continue
    if (/^CHANGE_ME/i.test(v) || v.includes('example') || v === 'kenelafia') {
      findings.push(`${key} still looks like a template / demo placeholder.`)
    }
  }

  for (const key of [
    'TOMBSTONE_RETENTION_DAYS',
    'SITE_OFFBOARDING_RETENTION_DAYS',
    'RETENTION_LEGAL_BASIS',
    'ACCESS_AUDIT_RETENTION_DAYS',
  ]) {
    const v = get(key)
    if (v && /TODO\s*\(legal\)/i.test(v)) {
      findings.push(`${key} still carries TODO (legal) — counsel must set a real value.`)
    }
  }

  if (get('WEBHOOK_DEV_ALLOW_LOOPBACK') === 'true') {
    findings.push('WEBHOOK_DEV_ALLOW_LOOPBACK=true is refused under NODE_ENV=production.')
  }

  return findings
}

/**
 * Resolve the env file the operator named. Relative paths stay inside the repository;
 * an absolute path is accepted only when its name starts with `.env` (the go-live runbook
 * passes `CHECK_PROD_ENV_FILE=/path/.env`). Anything else is refused before a read.
 *
 * @param {string} arg
 * @param {string} [root]
 */
export function resolveProdEnvPath(arg, root = ROOT) {
  if (typeof arg !== 'string' || arg.trim() === '') {
    throw new Error(`${LABEL}: empty path`)
  }
  const resolved = resolve(root, arg)
  const name = basename(resolved)
  if (!name.startsWith('.env')) {
    throw new Error(`${LABEL}: refusing to read a file whose name does not start with .env`)
  }
  if (!isAbsolute(arg)) {
    const rel = relative(resolve(root), resolved)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`${LABEL}: refusing a path outside the repository`)
    }
  }
  return resolved
}

function main() {
  const arg = process.argv[2] ?? process.env.CHECK_PROD_ENV_FILE ?? '.env.prod'
  let path
  try {
    path = resolveProdEnvPath(arg)
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(2)
  }
  if (!existsSync(path)) {
    console.error(`${LABEL}: missing ${path}`)
    console.error('Pass a path or set CHECK_PROD_ENV_FILE. Template: .env.prod.example')
    process.exit(2)
  }
  const findings = inspectProdEnv(parseEnv(readFileSync(path, 'utf8')))
  if (findings.length === 0) {
    console.log(`${LABEL}: ok (${path})`)
    return
  }
  console.error(`${LABEL}: ${findings.length} finding(s) in ${path}`)
  for (const f of findings) console.error(`  - ${f}`)
  process.exit(1)
}

if (isEntryPoint(import.meta.url)) main()
