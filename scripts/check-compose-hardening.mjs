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
  text.split('\n').forEach((line, i) => {
    const raw = line.endsWith('\r') ? line.slice(0, -1) : line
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
      if (!/^ {4}read_only:\s*true\s*$/m.test(body)) {
        findings.push(`${where}: service ${name} lacks \`read_only: true\`.`)
      }
      if (!/^ {4}cap_drop:[ \t]*\n[ \t]+- ALL[ \t]*$/m.test(body)) {
        findings.push(`${where}: service ${name} does not drop ALL capabilities.`)
      }
      if (!/no-new-privileges:true/.test(body)) {
        findings.push(`${where}: service ${name} lacks no-new-privileges.`)
      }
    }
    if (CAPPED_TMP.includes(name)) {
      const tmp = /^ {6}- (\/tmp\S*)[ \t]*$/m.exec(body)
      if (!tmp) findings.push(`${where}: service ${name} has no /tmp tmpfs.`)
      else if (!/size=\d+[mg]/i.test(tmp[1]) || !tmp[1].includes('noexec')) {
        findings.push(
          `${where}: service ${name}'s /tmp tmpfs needs a size= cap and noexec (got ${tmp[1]}).`,
        )
      }
    }
    for (const sock of body.matchAll(/^[ \t]+- (\S*docker\.sock\S*)[ \t]*$/gm)) {
      if (!profiled) {
        findings.push(
          `${where}: service ${name} mounts docker.sock outside a profile — production must not.`,
        )
      }
      if (!sock[1].endsWith(':ro')) {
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
