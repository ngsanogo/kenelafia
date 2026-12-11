/**
 * Compile the modules the server imports at runtime into JavaScript plain Node can load.
 *
 * WHY A BUILT ENTRY. The sync-api image runs compiled JavaScript, and the workspace packages it
 * imports are materialised under `node_modules`, where Node refuses to strip TypeScript types
 * (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`) — so any export the server reaches transitively,
 * such as `@kenelafia/core/valueType` and `@kenelafia/core/identifier`, must resolve to built JS.
 *
 * So an export the server imports for a VALUE names a built file in its `default` condition, while
 * `types`, `development` and `production` keep naming the source: those are the conditions
 * TypeScript and Vite resolve (the PWA's dev server, its build, every Vitest run), and Node
 * matches none of them. The PWA (which reads this package through its `@/core/…` alias) and every
 * test keep reading `src/`; only Node reads `dist/`.
 *
 * This script runs `tsc`, then imports EVERY built entry `package.json` declares with Node itself:
 * a build that does not throw here is the one the container runs. The built entries import nothing
 * relative; one that starts to fails here with `ERR_MODULE_NOT_FOUND` (Node ESM does not resolve
 * the extensionless specifiers `tsc` keeps — `packages/domain/scripts/build-node.mjs` shows the
 * rewrite such an entry would need).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const name = '@kenelafia/core'
// Stage then rename: concurrent builds must not observe a half-deleted dist/.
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

console.log(`build ${name}: ${builtEntries.length} entries loaded by Node`)
