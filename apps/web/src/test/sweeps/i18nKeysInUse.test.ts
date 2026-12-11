import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { parseSync } from 'vite'
import { describe, expect, it } from 'vitest'
import { fr } from '@/i18n/fr'
import { patientFr } from '@kenelafia/i18n/patient/fr'

/**
 * Every UI string key must be read by product code — dead keys fail.
 * Reads recognised: `S.…` / aliases / registry `(s) => …`; computed steps read the whole sub-tree;
 * sub-tree passed as a value counts as all of it. Errs toward "used".
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../../..')
const SCANNED = ['apps/web/src']

type Node = { type: string; start: number; [k: string]: unknown }

const WRAPPERS = new Set([
  'TSAsExpression',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'ParenthesizedExpression',
  'ChainExpression',
])

function unwrap(n: Node | undefined): Node | undefined {
  return n && WRAPPERS.has(n.type) ? unwrap(n.expression as Node) : n
}

function isNode(v: unknown): v is Node {
  return typeof v === 'object' && v !== null && typeof (v as Node).type === 'string'
}

function walk(n: Node, fn: (n: Node, parent: Node | null) => void, parent: Node | null = null) {
  fn(n, parent)
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) for (const c of v) if (isNode(c)) walk(c, fn, n)
    if (isNode(v)) walk(v, fn, n)
  }
}

/** Every leaf (string or function) of the bundle, as a dot path. */
function leafPaths(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(obj).flatMap(([k, v]) => {
    const path = prefix ? `${prefix}.${k}` : k
    return v !== null && typeof v === 'object' ? leafPaths(v as Record<string, unknown>, path) : [path]
  })
}

type Bundle = Record<string, unknown>

/** The deepest bundle node `segs` names, as a dot path ('' when it names none). */
function bundleNode(segs: readonly string[], bundle: Bundle): string {
  let node: unknown = bundle
  const out: string[] = []
  for (const seg of segs) {
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, seg)) break
    node = (node as Record<string, unknown>)[seg]
    out.push(seg)
  }
  return out.join('.')
}

/** Bundle sub-trees read by one source file. `root` is `S` (clinical) or `P` (patient pages). */
function readsIn(file: string, src: string, root = 'S', bundle: Bundle = fr): Set<string> {
  const { program, errors } = parseSync(file, src)
  if (errors.length) throw new Error(`${file}: unparseable (${String(errors[0]?.message)})`)
  const aliases = new Map<string, string[]>([[root, []]])

  const chain = (n0: Node | undefined): { segs: string[]; dynamic: boolean } | null => {
    const n = unwrap(n0)
    if (!n) return null
    if (n.type === 'Identifier') {
      const base = aliases.get(n.name as string)
      return base ? { segs: [...base], dynamic: false } : null
    }
    if (n.type !== 'MemberExpression') return null
    const base = chain(n.object as Node)
    if (!base || base.dynamic) return base
    const prop = n.property as Node
    if (!n.computed && prop.type === 'Identifier') {
      return { segs: [...base.segs, prop.name as string], dynamic: false }
    }
    if (n.computed && prop.type === 'Literal') {
      return { segs: [...base.segs, String(prop.value)], dynamic: false }
    }
    return { segs: base.segs, dynamic: true }
  }

  // Pass 1 — aliases: `const T = S.lab`, and the registry's `(s) => s.nav.x` callbacks.
  walk(program as unknown as Node, (n) => {
    if (n.type === 'VariableDeclarator' && isNode(n.init) && (n.id as Node).type === 'Identifier') {
      const c = chain(n.init)
      if (c && !c.dynamic && c.segs.length > 0) aliases.set((n.id as Node).name as string, c.segs)
    }
    const params = n.params as Node[] | undefined
    if (
      (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') &&
      root === 'S' &&
      params?.length === 1 &&
      params[0].type === 'Identifier' &&
      params[0].name === 's'
    ) {
      aliases.set('s', [])
    }
  })

  // Pass 2 — outermost chain only (wrappers are the chain head).
  const reads = new Set<string>()
  walk(program as unknown as Node, (n, parent) => {
    if (n.type !== 'MemberExpression' && n.type !== 'Identifier' && !WRAPPERS.has(n.type)) return
    if (parent && WRAPPERS.has(parent.type)) return
    if (parent?.type === 'MemberExpression' && parent.object === n) return
    const c = chain(n)
    if (!c) return
    const node = bundleNode(c.segs, bundle)
    if (node) reads.add(node)
  })
  return reads
}

function productSources(scanned: readonly string[] = SCANNED): string[] {
  return execFileSync('git', ['ls-files', '-z', ...scanned], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.d.ts') && !/\.(test|coverage)\./.test(f))
}

function isRead(path: string, reads: ReadonlySet<string>): boolean {
  for (let p = path; p; p = p.slice(0, Math.max(0, p.lastIndexOf('.')))) if (reads.has(p)) return true
  return false
}

describe('i18n keys in use', () => {
  it('every key of the fr bundle is read by product code', () => {
    const reads = new Set<string>()
    for (const file of productSources()) {
      for (const r of readsIn(file, readFileSync(join(ROOT, file), 'utf8'))) reads.add(r)
    }
    const dead = leafPaths(fr).filter((k) => !isRead(k, reads))
    expect(dead, 'dead i18n keys — delete them from fr.ts and en.ts, or wire them').toEqual([])
  })

  it('every key of the patient pages’ bundle is read by the patient pages', () => {
    const reads = new Set<string>()
    for (const file of productSources(['apps/web/src/patient'])) {
      for (const r of readsIn(file, readFileSync(join(ROOT, file), 'utf8'), 'P', patientFr)) reads.add(r)
    }
    expect(reads.size).toBeGreaterThan(20)
    const dead = leafPaths(patientFr).filter((k) => !isRead(k, reads))
    expect(
      dead,
      'dead patient strings — delete them from patient/fr.ts and en.ts, or wire them',
    ).toEqual([])
  })
})

describe('readsIn — what counts as a read', () => {
  const reads = (src: string) => [...readsIn('probe.tsx', src)].sort()

  it('reads a direct chain, an alias and the registry callback', () => {
    expect(reads(`const a = S.imaging.title`)).toEqual(['imaging.title'])
    expect(reads(`const T = S.prescription\nconst b = T.printTitle`)).toEqual([
      'prescription',
      'prescription.printTitle',
    ])
    expect(reads(`const m = { label: (s) => s.nav.agenda }`)).toEqual(['nav.agenda'])
  })

  it('stops at the deepest bundle node and keeps a computed lookup as its whole sub-tree', () => {
    expect(reads(`const m = S.patient.months.map((x) => x)`)).toEqual(['patient.months'])
    expect(reads(`const t = S.attachments.categories[kind]`)).toEqual(['attachments.categories'])
    expect(reads(`const t = S.clinical.alerts[k as Key]`)).toEqual(['clinical.alerts'])
  })

  it('reads through parentheses, casts and optional chaining', () => {
    expect(reads(`const a = ok ? (S.encounter.cancelled) : (S.encounter.inProgress)`)).toEqual([
      'encounter.cancelled',
      'encounter.inProgress',
    ])
    expect(reads(`const a = (S.imaging as Labels).title`)).toEqual(['imaging.title'])
  })

  it('ignores an unrelated object that happens to share a key name', () => {
    expect(reads(`const x = other.imaging.title`)).toEqual([])
  })
})
