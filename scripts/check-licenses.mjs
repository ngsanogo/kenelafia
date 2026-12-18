#!/usr/bin/env node
/**
 * Allowlist gate: every installed package licence must be accepted for its scope (production vs
 * development). Unlisted licences fail closed; `licenses.policy.json` is the reviewed source of truth.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT, isEntryPoint } from './lib/entry.mjs'
import { fetchLicensesJson, flattenLicenses, parseLicensesGrouped } from './lib/pnpm-licenses.mjs'

const LABEL = 'check-licenses'

/** Committed policy — licence decisions are reviewable as diffs. */
export const POLICY_PATH = 'licenses.policy.json'

/**
 * Case-insensitive end-anchored glob for SPDX ids and scoped package names (platform suffixes).
 *
 * @param {string} pattern
 */
function globToRegExp(pattern) {
  // Split on `*` before escaping — placeholder split breaks patterns with literal spaces.
  const escaped = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*')
  return new RegExp(`^${escaped}$`, 'i')
}

/**
 * Top-level OR/AND split for SPDX expressions (no extra dependency). Unparseable input fails closed.
 *
 * @param {string} expr
 * @param {'OR' | 'AND'} op
 * @returns {string[] | null} operands, or null when `op` does not appear at depth 0
 */
function splitTopLevel(expr, op) {
  /** @type {string[]} */
  const parts = []
  let depth = 0
  let current = ''
  const tokens = expr.split(/\s+/)
  let found = false
  for (const token of tokens) {
    depth += (token.match(/\(/g) ?? []).length
    depth -= (token.match(/\)/g) ?? []).length
    if (depth === 0 && token.toUpperCase() === op) {
      parts.push(current.trim())
      current = ''
      found = true
      continue
    }
    current = current ? `${current} ${token}` : token
  }
  if (!found) return null
  parts.push(current.trim())
  return parts.filter(Boolean)
}

/**
 * OR: one allowed operand suffices; AND: all required. `WITH` stays whole — exceptions change terms.
 *
 * @param {string} expr
 * @param {(id: string) => boolean} accept
 * @returns {boolean}
 */
export function satisfiesSpdx(expr, accept) {
  const trimmed = expr.trim()
  if (!trimmed) return false

  const or = splitTopLevel(trimmed, 'OR')
  if (or) return or.some((part) => satisfiesSpdx(part, accept))

  const and = splitTopLevel(trimmed, 'AND')
  if (and) return and.every((part) => satisfiesSpdx(part, accept))

  // Strip one balanced paren layer and retry.
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice(1, -1)
    let depth = 0
    let balanced = true
    for (const ch of inner) {
      if (ch === '(') depth += 1
      else if (ch === ')') depth -= 1
      if (depth < 0) balanced = false
    }
    if (balanced && depth === 0) return satisfiesSpdx(inner, accept)
  }

  return accept(trimmed)
}

/**
 * Every id an expression mentions — used only to explain a refusal, never to decide one.
 * @param {string} expr
 * @returns {string[]}
 */
export function spdxIds(expr) {
  const flattened = expr.replace(/[()]/g, ' ')
  const parts = []
  let buf = ''
  for (const token of flattened.split(/\s+/)) {
    if (!token) continue
    const upper = token.toUpperCase()
    if (upper === 'OR' || upper === 'AND') {
      if (buf.trim()) parts.push(buf.trim())
      buf = ''
      continue
    }
    buf = buf ? `${buf} ${token}` : token
  }
  if (buf.trim()) parts.push(buf.trim())
  return parts.filter(Boolean)
}

/**
 * Malformed policy is a failure, not a permissive default.
 *
 * @param {unknown} raw
 * @returns {{ policy: any, problems: string[] }}
 */
export function validatePolicy(raw) {
  /** @type {string[]} */
  const problems = []
  const policy = /** @type {any} */ (raw)

  if (!policy || typeof policy !== 'object') {
    return { policy: null, problems: [`${POLICY_PATH} is not an object`] }
  }
  if (!Array.isArray(policy.denied)) problems.push(`${POLICY_PATH}: "denied" must be an array`)

  for (const scope of ['production', 'development']) {
    const s = policy[scope]
    if (!s || typeof s !== 'object') {
      problems.push(`${POLICY_PATH}: missing "${scope}" scope`)
      continue
    }
    if (!Array.isArray(s.allow) || s.allow.length === 0) {
      problems.push(`${POLICY_PATH}: "${scope}.allow" must be a non-empty array`)
    }
    if (!Array.isArray(s.exceptions)) {
      problems.push(`${POLICY_PATH}: "${scope}.exceptions" must be an array`)
    }
    for (const [i, ex] of (Array.isArray(s.exceptions) ? s.exceptions : []).entries()) {
      for (const field of ['packages', 'license', 'reason', 'record']) {
        if (typeof ex?.[field] !== 'string' || !ex[field].trim()) {
          problems.push(`${POLICY_PATH}: ${scope}.exceptions[${i}] needs a non-empty "${field}"`)
        }
      }
      // Exception on a denied pattern is ineffective — fix denied or drop the exception.
      if (typeof ex?.license === 'string') {
        const hit = (Array.isArray(policy.denied) ? policy.denied : [])
          .filter((d) => typeof d?.pattern === 'string')
          .find((d) => globToRegExp(d.pattern).test(ex.license))
        if (hit) {
          problems.push(
            `${POLICY_PATH}: ${scope}.exceptions[${i}] grants "${ex.license}", which matches ` +
              `denied pattern "${hit.pattern}". Denial outranks an exception — remove the family ` +
              'from "denied" deliberately, or drop the exception.',
          )
        }
      }
    }
    // Rationale for a licence not in allow is misleading.
    for (const id of Object.keys(s.rationale ?? {})) {
      if (Array.isArray(s.allow) && !s.allow.includes(id)) {
        problems.push(
          `${POLICY_PATH}: ${scope}.rationale has "${id}", which is not in ${scope}.allow — ` +
            'remove the note or restore the permission it explains',
        )
      }
    }
  }

  for (const [i, entry] of (Array.isArray(policy.denied) ? policy.denied : []).entries()) {
    for (const field of ['pattern', 'reason']) {
      if (typeof entry?.[field] !== 'string' || !entry[field].trim()) {
        problems.push(`${POLICY_PATH}: denied[${i}] needs a non-empty "${field}"`)
      }
    }
  }

  // allow ∩ denied would silently never apply — denial wins at runtime.
  const denyPatterns = (Array.isArray(policy.denied) ? policy.denied : [])
    .filter((d) => typeof d?.pattern === 'string')
    .map((d) => ({ ...d, re: globToRegExp(d.pattern) }))
  for (const scope of ['production', 'development']) {
    for (const id of policy[scope]?.allow ?? []) {
      const hit = denyPatterns.find((d) => d.re.test(id))
      if (hit) {
        problems.push(
          `${POLICY_PATH}: "${id}" is in ${scope}.allow and also matches denied pattern ` +
            `"${hit.pattern}" — a permission that can never apply`,
        )
      }
    }
  }

  return { policy, problems }
}

/**
 * @typedef {{ name: string, license: string, versions: string[] }} Pkg
 */

/** `name@version` identity, so a package that is prod at one version and dev at another splits. */
const keysOf = (p) => (p.versions.length ? p.versions.map((v) => `${p.name}@${v}`) : [p.name])

/**
 * Production vs development by subtracting prod keys from the full tree (one resolution, no drift).
 *
 * @param {Pkg[]} prod
 * @param {Pkg[]} all
 * @returns {{ production: Pkg[], development: Pkg[] }}
 */
export function partitionScopes(prod, all) {
  const shipped = new Set(prod.flatMap(keysOf))
  /** @type {Pkg[]} */
  const development = []
  for (const pkg of all) {
    const unshipped = keysOf(pkg).filter((k) => !shipped.has(k))
    if (unshipped.length === 0) continue
    development.push({
      ...pkg,
      versions: pkg.versions.filter((v) => !shipped.has(`${pkg.name}@${v}`)),
    })
  }
  return { production: prod, development }
}

/**
 * @param {{ policy: any, prod: Pkg[], all: Pkg[] }} input
 * @returns {{ violations: Array<{ scope: string, name: string, versions: string[], license: string, reason: string }>, unusedExceptions: Array<{ scope: string, packages: string, license: string }>, stats: Record<string, { packages: number, families: string[] }> }}
 */
export function inspect({ policy, prod, all }) {
  const denyPatterns = (policy.denied ?? []).map((d) => ({ ...d, re: globToRegExp(d.pattern) }))
  const { production, development } = partitionScopes(prod, all)

  /** @type {Array<{ scope: string, name: string, versions: string[], license: string, reason: string }>} */
  const violations = []
  /** @type {Array<{ scope: string, packages: string, license: string }>} */
  const unusedExceptions = []
  /** @type {Record<string, { packages: number, families: string[] }>} */
  const stats = {}

  for (const [scope, packages] of Object.entries({ production, development })) {
    const rules = policy[scope]
    const allowed = new Set((rules.allow ?? []).map((id) => id.toLowerCase()))
    const exceptions = (rules.exceptions ?? []).map((ex) => ({
      ...ex,
      re: globToRegExp(ex.packages),
      used: false,
    }))

    const families = new Set()
    for (const pkg of packages) {
      const raw = String(pkg.license ?? '').trim()
      families.add(raw)

      const denied = denyPatterns.find((d) => d.re.test(raw))
      const exception = exceptions.find(
        (ex) => ex.re.test(pkg.name) && ex.license.toLowerCase() === raw.toLowerCase(),
      )
      // Denied families outrank per-package exceptions.
      if (exception && !denied) {
        exception.used = true
        continue
      }
      if (denied) {
        violations.push({
          scope,
          name: pkg.name,
          versions: pkg.versions,
          license: raw,
          reason: `denied by policy ("${denied.pattern}"): ${denied.reason}`,
        })
        continue
      }
      const ok = satisfiesSpdx(raw, (id) => {
        if (denyPatterns.some((d) => d.re.test(id))) return false
        return allowed.has(id.toLowerCase())
      })
      if (!ok) {
        const unknown = spdxIds(raw).filter((id) => !allowed.has(id.toLowerCase()))
        violations.push({
          scope,
          name: pkg.name,
          versions: pkg.versions,
          license: raw,
          reason: `not on the ${scope} allowlist (unrecognised: ${unknown.join(', ') || raw})`,
        })
      }
    }

    for (const ex of exceptions) {
      if (!ex.used) unusedExceptions.push({ scope, packages: ex.packages, license: ex.license })
    }
    stats[scope] = {
      packages: packages.length,
      families: [...families].sort((a, b) => a.localeCompare(b)),
    }
  }

  return { violations, unusedExceptions, stats }
}

/**
 * Policy + installed tree. Injectable `fetch` so tests exercise this module, not a duplicate.
 *
 * @param {{ cwd?: string, fetch?: (opts: { cwd: string, prod: boolean }) => string }} [opts]
 */
export function run(opts = {}) {
  const cwd = opts.cwd ?? ROOT
  const fetch = opts.fetch ?? fetchLicensesJson
  const policyRaw = JSON.parse(readFileSync(join(cwd, POLICY_PATH), 'utf8'))
  const { policy, problems } = validatePolicy(policyRaw)
  if (problems.length > 0) {
    return { problems, violations: [], unusedExceptions: [], stats: {} }
  }

  const prod = flattenLicenses(parseLicensesGrouped(fetch({ cwd, prod: true })))
  const all = flattenLicenses(parseLicensesGrouped(fetch({ cwd, prod: false })))

  // Empty inventory would trivially pass — refuse.
  if (prod.length === 0 || all.length === 0) {
    return {
      problems: [
        'empty dependency inventory — refusing to certify licences for a tree pnpm reports as ' +
          'having no packages. Run `pnpm install` and retry.',
      ],
      violations: [],
      unusedExceptions: [],
      stats: {},
    }
  }

  return { problems: [], ...inspect({ policy, prod, all }) }
}

function main() {
  let result
  try {
    result = run()
  } catch (err) {
    console.error(`${LABEL}: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }

  const { problems, violations, unusedExceptions, stats } = result
  let failed = false

  for (const problem of problems) {
    console.error(`${LABEL}: ${problem}`)
    failed = true
  }

  for (const v of violations) {
    const at = v.versions.length ? `@${v.versions.join(', ')}` : ''
    console.error(`${LABEL}: [${v.scope}] ${v.name}${at} — "${v.license}"\n    ${v.reason}`)
    failed = true
  }

  for (const ex of unusedExceptions) {
    console.error(
      `${LABEL}: ${ex.scope}.exceptions grants "${ex.license}" to "${ex.packages}", which matches ` +
        'no installed package. Remove the exception, or say why it must outlive its dependency.',
    )
    failed = true
  }

  if (failed) {
    console.error(
      `\n  Adding a licence family is a DECISION, not a lockfile detail.\n` +
        `  Read the licence, then either drop the dependency or record the choice in ` +
        `${POLICY_PATH}\n  with the reason a reviewer needs — never a bare entry.`,
    )
    process.exit(1)
  }

  for (const [scope, s] of Object.entries(stats)) {
    console.log(
      `${LABEL}: ${scope} — ${s.packages} packages, ${s.families.length} licence families, all on the reviewed allowlist.`,
    )
  }
}

if (isEntryPoint(import.meta.url)) {
  main()
}
