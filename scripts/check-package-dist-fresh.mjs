#!/usr/bin/env node
/**
 * Fails when a package Node loads via `dist/` has a source file newer than its compiled sibling.
 * api-contract / omop-cdm always resolve to dist for the sync server; Vite/Vitest alias to src —
 * a stale dist makes tests green while the server runs yesterday's JS.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ROOT, isEntryPoint } from './lib/entry.mjs'

/** Packages whose whole Node entry is dist. Every source file must have a sibling. */
const DIST_GATED = ['api-contract', 'omop-cdm']

/**
 * Packages that ship source to Vite and dist only for the exports the server imports
 * for a value. Checking every source file would fail: most of domain has no dist.
 */
const DIST_EXPORT_GATED = ['domain', 'core']

/**
 * @param {string} dir
 * @param {(name: string) => boolean} keep
 * @param {string[]} acc
 */
function walk(dir, keep, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) walk(p, keep, acc)
    else if (keep(entry.name)) acc.push(p)
  }
  return acc
}

/**
 * @param {string} pkgName
 * @returns {string[]}
 */
export function staleModules(pkgName) {
  const srcDir = join(ROOT, 'packages', pkgName, 'src')
  const distDir = join(ROOT, 'packages', pkgName, 'dist')
  if (!existsSync(srcDir)) return [`packages/${pkgName}/src missing`]
  if (!existsSync(distDir))
    return [`packages/${pkgName}/dist missing — run pnpm --filter @kenelafia/${pkgName} build`]
  const stale = []
  for (const src of walk(
    srcDir,
    (n) => n.endsWith('.ts') && !n.includes('.test.') && !n.includes('.property.'),
  )) {
    const rel = relative(srcDir, src).replace(/\.ts$/, '.js')
    const dist = join(distDir, rel)
    if (!existsSync(dist)) {
      stale.push(`${pkgName}:${rel} (missing dist)`)
      continue
    }
    if (statSync(src).mtimeMs > statSync(dist).mtimeMs + 2000) {
      stale.push(`${pkgName}:${rel}`)
    }
  }
  return stale
}

/**
 * Relative dist paths (`consent.js`) named by an export whose `default` is compiled JS.
 * @param {string} pkgName
 * @returns {string[]}
 */
export function distExportRels(pkgName) {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'packages', pkgName, 'package.json'), 'utf8'))
  /** @type {string[]} */
  const rels = []
  for (const value of Object.values(pkg.exports ?? {})) {
    const def = typeof value === 'string' ? value : value?.default
    if (typeof def === 'string' && def.includes('/dist/') && def.endsWith('.js')) {
      rels.push(def.replace(/^\.\/dist\//, ''))
    }
  }
  return rels
}

/**
 * @param {string} pkgName
 * @returns {string[]}
 */
export function staleDistExports(pkgName) {
  const srcDir = join(ROOT, 'packages', pkgName, 'src')
  const distDir = join(ROOT, 'packages', pkgName, 'dist')
  if (!existsSync(distDir)) {
    return [`packages/${pkgName}/dist missing — run pnpm --filter @kenelafia/${pkgName} build`]
  }
  const stale = []
  for (const rel of distExportRels(pkgName)) {
    const src = join(srcDir, rel.replace(/\.js$/, '.ts'))
    const dist = join(distDir, rel)
    if (!existsSync(src)) {
      stale.push(`${pkgName}:${rel} (no source)`)
      continue
    }
    if (!existsSync(dist)) {
      stale.push(`${pkgName}:${rel} (missing dist)`)
      continue
    }
    if (statSync(src).mtimeMs > statSync(dist).mtimeMs + 2000) {
      stale.push(`${pkgName}:${rel}`)
    }
  }
  return stale
}

export function inspect() {
  return [...DIST_GATED.flatMap(staleModules), ...DIST_EXPORT_GATED.flatMap(staleDistExports)]
}

function main() {
  const findings = inspect()
  if (findings.length === 0) {
    console.log('check-package-dist-fresh: ok')
    return
  }
  console.error('check-package-dist-fresh: stale dist — rebuild before shipping sync-api:')
  for (const f of findings) console.error(`  - ${f}`)
  console.error(
    '  fix: pnpm --filter @kenelafia/api-contract --filter @kenelafia/omop-cdm --filter @kenelafia/domain --filter @kenelafia/core build',
  )
  process.exit(1)
}

if (isEntryPoint(import.meta.url)) main()
