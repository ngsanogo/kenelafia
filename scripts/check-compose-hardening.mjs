#!/usr/bin/env node
/**
 * Fails when docker-compose.yml services lack non-root user, read-only rootfs, cap_drop ALL,
 * capped noexec /tmp, or mount docker.sock outside a profile / writable. Scope: docker-compose.yml.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, isEntryPoint } from './lib/entry.mjs'

const LABEL = 'check-compose-hardening'
const PROD_COMPOSE = 'docker-compose.yml'

/** postgres/rustfs omitted: they manage data dirs and drop privs in their entrypoints. */
const NON_ROOT = ['web', 'sync-api', 'sync-api-migrate', 'backup']
const CAPPED_TMP = ['web', 'sync-api', 'sync-api-migrate']
const LOCKED_DOWN = [...NON_ROOT, 'traefik']

/**
 * Split the `services:` block into one text block per service.
 * @param {string} text
 * @returns {Map<string, { line: number, body: string }>}
 */
export function serviceBlocks(text) {
  const out = new Map()
  let inServices = false
  let name = null
  let start = 0
  let buf = []
  const flush = () => {
    if (name) out.set(name, { line: start, body: buf.join('\n') })
  }
  text.split('\n').forEach((raw, i) => {
    if (/^services:\s*$/.test(raw)) {
      inServices = true
      return
    }
    if (inServices && /^[A-Za-z]/.test(raw)) {
      flush()
      name = null
      inServices = false
      return
    }
    if (!inServices) return
    const header = /^ {2}([A-Za-z0-9._-]+):\s*$/.exec(raw)
    if (header) {
      flush()
      name = header[1]
      start = i + 1
      buf = []
      return
    }
    buf.push(raw)
  })
  flush()
  return out
}

/**
 * @param {string} text compose file text
 * @returns {string[]} findings
 */
export function inspect(text) {
  const findings = []
  const services = serviceBlocks(text)
  for (const [name, { line, body }] of services) {
    const where = `${PROD_COMPOSE}:${line}`
    const profiled = /^ {4}profiles:\s*/m.test(body)
    if (NON_ROOT.includes(name)) {
      const user = /^ {4}user:\s*['"]?(\d+)(?::\d+)?['"]?\s*$/m.exec(body)
      if (!user) findings.push(`${where}: service ${name} has no explicit numeric \`user:\`.`)
      else if (user[1] === '0') findings.push(`${where}: service ${name} runs as root (user 0).`)
    }
    if (LOCKED_DOWN.includes(name)) {
      const lines = body.split('\n')
      if (!lines.some((l) => /^ {4}read_only:\s*true\s*$/.test(l))) {
        findings.push(`${where}: service ${name} lacks \`read_only: true\`.`)
      }
      const capDropAt = lines.findIndex((l) => /^ {4}cap_drop:\s*$/.test(l))
      const dropsAll =
        capDropAt >= 0 && lines[capDropAt + 1] != null && /^\s+- ALL\s*$/.test(lines[capDropAt + 1])
      if (!dropsAll) {
        findings.push(`${where}: service ${name} does not drop ALL capabilities.`)
      }
      if (!body.includes('no-new-privileges:true')) {
        findings.push(`${where}: service ${name} lacks no-new-privileges.`)
      }
    }
    if (CAPPED_TMP.includes(name)) {
      const tmpLine = body.split('\n').find((l) => {
        const trimmed = l.trim()
        return trimmed.startsWith('- ') && trimmed.includes('/tmp')
      })
      if (!tmpLine) findings.push(`${where}: service ${name} has no /tmp tmpfs.`)
      else {
        const mount = tmpLine.trim().slice(2).trim()
        const hasSize = /size=\d+[mg]/i.test(mount)
        if (!hasSize || !mount.includes('noexec')) {
          findings.push(
            `${where}: service ${name}'s /tmp tmpfs needs a size= cap and noexec (got ${mount}).`,
          )
        }
      }
    }
    for (const line of body.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('- ') || !trimmed.includes('docker.sock')) continue
      const mount = trimmed.slice(2).trim()
      if (!profiled) {
        findings.push(
          `${where}: service ${name} mounts docker.sock outside a profile — production must not.`,
        )
      }
      if (!mount.endsWith(':ro')) {
        findings.push(`${where}: service ${name} mounts docker.sock writable.`)
      }
    }
  }
  return findings
}

function main() {
  const text = readFileSync(join(ROOT, PROD_COMPOSE), 'utf8')
  const services = serviceBlocks(text)
  const missing = LOCKED_DOWN.filter((n) => !services.has(n))
  if (services.size === 0 || missing.length > 0) {
    console.error(
      `${LABEL}: ${PROD_COMPOSE} lacks service(s) ${missing.join(', ') || '(no services: block)'} — refusing to pass.`,
    )
    process.exit(1)
  }
  const findings = inspect(text)
  if (findings.length > 0) {
    console.error(`${LABEL}: ${findings.length} hardening violation(s).\n`)
    for (const finding of findings) console.error(`  ✗ ${finding}`)
    process.exit(1)
  }
  console.log(
    `${LABEL}: OK (${services.size} services; non-root, capped tmpfs, no production docker.sock).`,
  )
}

if (isEntryPoint(import.meta.url)) main()
