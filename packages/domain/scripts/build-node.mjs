/**
 * Compile the modules the server imports at runtime into JavaScript plain Node can load.
 *
 * WHY A BUILT ENTRY. The sync-api image runs compiled JavaScript, and the workspace packages it
 * imports are materialised under `node_modules`, where Node refuses to strip TypeScript types
 * (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). So every export of this package that the server
 * imports for a VALUE (not a type) names a built file in its `default` condition, while `types`,
 * `development` and `production` keep naming the source: those are the conditions TypeScript and
 * Vite resolve (the PWA's dev server, its build, every Vitest run), and Node matches none of them.
 * The PWA and every test keep reading `src/`; only Node reads `dist/`.
 *
 * `tsc` keeps extensionless relative specifiers, which Node ESM does not resolve. This script
 * appends `.js`, then imports EVERY built entry `package.json` declares with Node itself — a build
 * that does not throw here is the one the container runs. A new built entry needs two edits: its
 * export (conditions as below) and its source in `tsconfig.build.json` `include`; forgetting the
 * second fails here, not in the container.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const name = '@kenelafia/domain'
// Stage then rename so the live `dist/` appears atomically: removing it in place
// races a concurrent turbo/vite build mid-walk (ENOENT scandir).
const staging = join(root, `.dist-staging-${process.pid}`)

rmSync(staging, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })

const tsc = spawnSync('pnpm', ['exec', 'tsc', '-p', 'tsconfig.build.json', '--outDir', staging], {
  cwd: root,
  stdio: 'inherit',
})
if (tsc.status !== 0) {
  rmSync(staging, { recursive: true, force: true })
  process.exit(tsc.status ?? 1)
}

/**
 * Append `.js` to relative import/export specifiers that lack an extension.
 * Small patterns without nested quantifiers keep the rewrite linear (Sonar S8786).
 */
function rewriteSpecifiers(source) {
  let rewritten = 0
  const extend = (full, lead, quote, spec) => {
    if (spec.endsWith('.js') || spec.endsWith('.json')) return full
    rewritten += 1
    return `${lead}${quote}${spec}.js${quote}`
  }
  let next = source
  next = next.replace(/(\bfrom\s*)(['"])(\.[^'"]+)\2/g, extend)
  next = next.replace(/(\bimport\s*\(\s*)(['"])(\.[^'"]+)\2/g, extend)
  // A side-effect import at the start of a line. `[ \t]*`, not `\s*`: a line break before it
  // would give the engine two ways to read the same newlines.
  next = next.replace(/^([ \t]*import\s+)(['"])(\.[^'"]+)\2/gm, extend)
  return { next, rewritten }
}

function walk(dir, out = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch (err) {
    if (err && err.code === 'ENOENT') return out
    throw err
  }
  for (const entry of entries) {
    const path = join(dir, entry)
    let st
    try {
      st = statSync(path)
    } catch (err) {
      if (err && err.code === 'ENOENT') continue
      throw err
    }
    if (st.isDirectory()) walk(path, out)
    else if (entry.endsWith('.js')) out.push(path)
  }
  return out
}

let rewritten = 0
for (const file of walk(staging)) {
  const source = readFileSync(file, 'utf8')
  const { next, rewritten: fileRewrites } = rewriteSpecifiers(source)
  rewritten += fileRewrites
  if (next !== source) writeFileSync(file, next)
}

rmSync(dist, { recursive: true, force: true })
renameSync(staging, dist)

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const builtEntries = Object.entries(manifest.exports).filter(
  ([, target]) => typeof target === 'object' && String(target.default).startsWith('./dist/'),
)
for (const [subpath, target] of builtEntries) {
  const file = join(root, target.default)
  if (!existsSync(file)) {
    console.error(
      `build ${name}: export "${subpath}" names ${target.default}, which tsc did not emit — add its source to tsconfig.build.json "include"`,
    )
    process.exit(1)
  }
  await import(pathToFileURL(file).href)
}

const mod = await import(pathToFileURL(join(dist, 'reference/omopVocabulary.js')).href)
const seed = mod.omopVocabularySeed()
if (!seed?.concepts?.length || !seed?.vocabularies?.length) {
  console.error(
    `build ${name}: Node loaded dist/reference/omopVocabulary.js but omopVocabularySeed() is empty`,
  )
  process.exit(1)
}

console.log(
  `build ${name}: ${builtEntries.length} entries loaded by Node, ${seed.concepts.length} concepts, ${seed.vocabularies.length} vocabularies, ${rewritten} relative specifiers rewritten`,
)
