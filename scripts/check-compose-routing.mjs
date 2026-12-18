#!/usr/bin/env node
/**
 * Production routing contract on docker-compose.yml: no prod traefik/port publish, no @file
 * middleware, middleware declared on owning service, rules use PUBLIC_DOMAIN, no wildcard TLS /
 * HostRegexp, web and sync-api share hosts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, isEntryPoint } from './lib/entry.mjs'

const LABEL = 'check-compose-routing'
const PROD_COMPOSE = 'docker-compose.yml'

/** @returns {Array<{ key: string, value: string, line: number, service: string | null }>} */
export function traefikLabels(text) {
  const out = []
  let inServices = false
  let service = null
  text.split('\n').forEach((raw, i) => {
    if (/^services:\s*$/.test(raw)) {
      inServices = true
      service = null
      return
    }
    if (inServices && /^[A-Za-z]/.test(raw)) inServices = false
    if (inServices && /^  [a-zA-Z0-9_-]+:\s*$/.test(raw)) service = raw.trim().slice(0, -1)
    const colon = raw.indexOf(':')
    const keyPart = colon >= 0 ? raw.slice(0, colon).trim() : ''
    const m = keyPart.startsWith('traefik.') ? [raw, keyPart, raw.slice(colon + 1).trim()] : null
    if (m) {
      out.push({
        key: m[1],
        value: m[2].startsWith("'") && m[2].endsWith("'") && m[2].length >= 2 ? m[2].slice(1, -1) : m[2],
        line: i + 1,
        service,
      })
    }
  })
  return out
}

/**
 * The host matchers of a router rule, as one comparable string (`Host(…)`, `HostRegexp(…)`).
 *
 * @param {string} rule
 */
export function hostMatchers(rule) {
  return JSON.stringify(
    [...rule.matchAll(/Host(?:Regexp)?\(`[^`]*`\)/g)]
      .map((m) => m[0])
      .sort((a, b) => a.localeCompare(b)),
  )
}

/**
 * @param {Array<{ file: string, text: string }>} fragments
 * @returns {string[]} findings
 */
export function inspect(fragments) {
  const findings = []
  /** @type {Map<string, Map<string, { props: Map<string, string>, where: string }>>} */
  const middlewares = new Map()
  const used = []
  for (const { file, text } of fragments) {
    let service = null
    let profiled = false
    const flush = (i) => {
      if (service === 'traefik' && !profiled) {
        findings.push(`${file}:${i}: defines a traefik service — the edge is the host's.`)
      }
    }
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      const header = /^ {2}([A-Za-z0-9._-]+):\s*$/.exec(line)
      if (header) {
        flush(i)
        service = header[1]
        profiled = false
        return
      }
      if (/^ {4}profiles:\s*/.test(line)) profiled = true
      if (profiled) return
      if (/^ {4}ports:\s*$/.test(line)) {
        findings.push(`${file}:${i + 1}: publishes a port — the way in is the host's edge.`)
      }
    })
    flush(lines.length)
    // Middleware defs keyed by (file, service, name) — same name on different services is allowed.
    const perOwner = new Map()
    /** @type {Map<string, { hosts: string, where: string }>} */
    const ruleHosts = new Map()
    for (const { key, value, line, service } of traefikLabels(text)) {
      const where = `${file}:${line}`
      const owner = `${file}:${service ?? ''}`
      if (value.includes('@file')) findings.push(`${where}: \`${key}\` names an @file middleware.`)
      if (key.endsWith('.tls.domains[0].sans') && value.includes('*.${PUBLIC_DOMAIN')) {
        findings.push(`${where}: a wildcard TLS SAN — every facility is served on the root domain.`)
      }
      if (value.includes('HostRegexp(')) {
        findings.push(`${where}: HostRegexp — name each host, so TLS-ALPN can certify it.`)
      }
      const mw = /^traefik\.http\.middlewares\.([^.]+)\.(.+)$/.exec(key)
      if (mw) {
        const defKey = `${owner}\0${mw[1]}`
        if (!perOwner.has(defKey)) perOwner.set(defKey, { name: mw[1], props: new Map(), where, owner })
        perOwner.get(defKey).props.set(mw[2], value)
      }
      const r = /^traefik\.http\.routers\.([^.]+)\.(middlewares|rule)$/.exec(key)
      if (r?.[2] === 'middlewares') {
        for (const name of value
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)) {
          used.push({ name, where, router: r[1], owner })
        }
      }
      if (r?.[2] === 'rule' && !value.includes('${PUBLIC_DOMAIN')) {
        findings.push(`${where}: router ${r[1]}'s rule does not name \${PUBLIC_DOMAIN} (unscoped).`)
      }
      if (r?.[2] === 'rule') ruleHosts.set(r[1], { hosts: hostMatchers(value), where })
    }
    const web = ruleHosts.get('web')
    const api = ruleHosts.get('sync-api')
    if (web && api && web.hosts !== api.hosts) {
      findings.push(
        `${api.where}: router sync-api matches ${api.hosts}, router web (${web.where}) ${web.hosts} — ` +
          'every host that serves the PWA must serve its same-origin /api, and only those.',
      )
    }
    for (const def of perOwner.values()) {
      if (!middlewares.has(def.name)) middlewares.set(def.name, new Map())
      middlewares.get(def.name).set(def.owner, def)
    }
  }
  for (const { name, where, router, owner } of used) {
    if (!middlewares.get(name)?.has(owner)) {
      findings.push(
        `${where}: router ${router} uses middleware ${name}, which this service's labels do not declare.`,
      )
    }
  }
  for (const [name, byOwner] of middlewares) {
    const defs = [...byOwner.values()]
    const canon = (props) => JSON.stringify([...props].sort(([a], [b]) => a.localeCompare(b)))
    const first = canon(defs[0].props)
    for (const def of defs.slice(1)) {
      if (canon(def.props) !== first) {
        findings.push(`${def.where}: middleware ${name} differs from ${defs[0].where}.`)
      }
    }
  }
  return findings
}

function main() {
  const text = readFileSync(join(ROOT, PROD_COMPOSE), 'utf8')
  if (!/^services:\s*$/m.test(text)) {
    console.error(`${LABEL}: ${PROD_COMPOSE} has no services: block — refusing to pass.`)
    process.exit(1)
  }
  const fragments = [{ file: PROD_COMPOSE, text }]
  const routers = traefikLabels(text).filter(({ key }) =>
    /^traefik\.http\.routers\.[^.]+\.rule$/.test(key),
  )
  if (routers.length === 0) {
    console.error(`${LABEL}: no router label in ${PROD_COMPOSE} — refusing to pass.`)
    process.exit(1)
  }
  const findings = inspect(fragments)
  if (findings.length > 0) {
    console.error(`${LABEL}: ${findings.length} routing contract violation(s).\n`)
    for (const finding of findings) console.error(`  ✗ ${finding}`)
    process.exit(1)
  }
  console.log(
    `${LABEL}: OK (${routers.length} router(s) in ${PROD_COMPOSE}, ` +
      'every middleware declared on its own service, every rule scoped to PUBLIC_DOMAIN).',
  )
}

if (isEntryPoint(import.meta.url)) main()
