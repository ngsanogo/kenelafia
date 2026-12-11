/** Sabotage tests for third-party notices. */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  licensesEnv,
  resolveStoreDir,
  renderNoticesMarkdown,
  fetchLicensesJson,
  LicensesCommandError,
  noticesBodyForCompare,
  isPlatformNativeName,
} from './generate-third-party-notices.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(root, 'scripts/generate-third-party-notices.mjs')

describe('resolveStoreDir / licensesEnv', () => {
  it('prefers PNPM_STORE over a stale store setting, under either prefix', () => {
    const cleaned = licensesEnv({
      PATH: '/usr/bin',
      npm_config_store_dir: '/orphan/builds/.pnpm-store',
      pnpm_config_store_dir: '/orphan/builds/.pnpm-store',
      PNPM_STORE: '/project/.pnpm-store',
    })
    // pnpm 11+ reads pnpm_config_store_dir, not npm_config_store_dir.
    assert.equal(cleaned.pnpm_config_store_dir, '/project/.pnpm-store')
    assert.equal(cleaned.npm_config_store_dir, undefined, 'the inert old spelling must not survive')
    assert.equal(cleaned.PNPM_STORE, '/project/.pnpm-store')
  })

  it('reads storeDir from modules.yaml when PNPM_STORE is unset', () => {
    const resolved = resolveStoreDir({}, root)
    assert.ok(resolved, 'expected a store from the worktree install')
    assert.ok(resolved.includes('pnpm') || resolved.includes('store'), resolved)
    // storeDir in modules.yaml includes /vNN — strip for pnpm's store-dir setting.
    assert.doesNotMatch(resolved, /\/v\d+\/?$/, 'the layout version must be stripped')
  })
})

describe('renderNoticesMarkdown', () => {
  it('renders a grouped inventory', () => {
    const md = renderNoticesMarkdown(
      JSON.stringify({
        MIT: [{ name: 'left-pad', versions: ['1.0.0'], homepage: 'https://example.test' }],
        ISC: [{ name: 'once', versions: ['1.4.0'] }],
      }),
    )
    assert.match(md, /## ISC/)
    assert.match(md, /## MIT/)
    assert.match(md, /^- left-pad — https:\/\/example\.test$/m)
    assert.match(md, /^- once$/m)
    assert.match(md, /Total: 2 packages\./)
  })

  /** A version bump that keeps the licence must not ask for a new notices commit. */
  it('names no version: a bump that keeps the licence leaves the document unchanged', () => {
    const before = JSON.stringify({ MIT: [{ name: 'left-pad', versions: ['1.0.0'] }] })
    const after = JSON.stringify({ MIT: [{ name: 'left-pad', versions: ['1.0.1', '2.0.0'] }] })
    assert.equal(renderNoticesMarkdown(after), renderNoticesMarkdown(before))
    const relicensed = JSON.stringify({ ISC: [{ name: 'left-pad', versions: ['1.0.1'] }] })
    assert.notEqual(renderNoticesMarkdown(relicensed), renderNoticesMarkdown(before))
  })

  /** Renderer output must not depend on wall clock (committed artefact). */
  it('is reproducible: two renders of one input are byte-identical', async () => {
    const raw = JSON.stringify({ MIT: [{ name: 'left-pad', versions: ['1.0.0'] }] })
    const first = renderNoticesMarkdown(raw)
    await new Promise((resolve) => setTimeout(resolve, 5))
    assert.equal(renderNoticesMarkdown(raw), first)
    assert.doesNotMatch(first, /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, 'no ISO timestamp may be emitted')
  })

  it('refuses an empty inventory (fail-closed)', () => {
    assert.throws(() => renderNoticesMarkdown('{}'), /empty inventory/)
  })

  it('refuses a pnpm error object shaped as JSON', () => {
    assert.throws(
      () =>
        renderNoticesMarkdown(
          JSON.stringify({ error: { code: 'ERR_PNPM_MISSING_PACKAGE_INDEX_FILE', message: 'boom' } }),
        ),
      /error object/,
    )
  })

  it('refuses unparseable JSON', () => {
    assert.throws(() => renderNoticesMarkdown('not-json'), /unparseable/)
  })
})

describe('fetchLicensesJson', () => {
  it('surfaces stdout/stderr when pnpm exits non-zero', () => {
    const boom = () => {
      const err = new Error('spawn failed')
      /** @type {Error & { status: number, stdout: string, stderr: string }} */
      const rich = /** @type {*} */ (err)
      rich.status = 1
      rich.stdout = '{"partial":true}'
      rich.stderr = 'Unknown option: store-dir'
      throw rich
    }
    assert.throws(
      () => fetchLicensesJson({ run: /** @type {*} */ (boom) }),
      (err) => {
        assert.ok(err instanceof LicensesCommandError)
        assert.equal(err.status, 1)
        assert.match(err.stderr, /store-dir/)
        return true
      },
    )
  })

  it('pins pnpm_config_store_dir to PNPM_STORE for the child', () => {
    /** @type {NodeJS.ProcessEnv | undefined} */
    let seen
    const run = (_cmd, _args, opts) => {
      seen = opts.env
      return JSON.stringify({ MIT: [{ name: 'x', versions: ['1'] }] })
    }
    fetchLicensesJson({
      run: /** @type {*} */ (run),
      env: { npm_config_store_dir: '/orphan', PNPM_STORE: '/good/.pnpm-store', KEEP: '1' },
    })
    assert.equal(seen?.KEEP, '1')
    assert.equal(seen?.pnpm_config_store_dir, '/good/.pnpm-store')
  })

  it('asks for the whole workspace: pnpm 12 lists only the root project otherwise', () => {
    // Root `--prod` alone is `{}`; workspace needs `--recursive`.
    /** @type {string[][]} */
    const calls = []
    const run = (_cmd, args) => {
      calls.push(args)
      return JSON.stringify({ MIT: [{ name: 'x', versions: ['1'] }] })
    }
    fetchLicensesJson({ run: /** @type {*} */ (run), env: {} })
    fetchLicensesJson({ run: /** @type {*} */ (run), env: {}, prod: false })
    assert.deepEqual(calls, [
      ['licenses', 'list', '--recursive', '--prod', '--json'],
      ['licenses', 'list', '--recursive', '--json'],
    ])
  })
})

describe('noticesBodyForCompare', () => {
  it('still sees a real inventory change', () => {
    const a = '# Third-party notices\n\n## MIT\n'
    const b = '# Third-party notices\n\n## Apache-2.0\n'
    assert.notEqual(noticesBodyForCompare(a), noticesBodyForCompare(b))
  })

  /** Drift gate ignores host-native binaries only, not real dependency changes. */
  it('ignores host-gated native packages so the gate is not machine-specific', () => {
    const macos = [
      '# Third-party notices',
      '## MIT',
      '',
      '- @esbuild/darwin-arm64 0.28.1 — https://esbuild.github.io',
      '- @rolldown/binding-darwin-arm64 1.2.3 — https://rolldown.rs/',
      '- fsevents 2.3.3 — https://github.com/fsevents/fsevents',
      '- hono 4.13.0 — https://hono.dev',
      '- lightningcss-darwin-arm64 1.0.0 — https://lightningcss.dev',
      '',
      'Total: 5 packages.',
    ].join('\n')
    const linuxCi = [
      '# Third-party notices',
      '## MIT',
      '',
      '- @esbuild/linux-x64 0.28.1 — https://esbuild.github.io',
      '- @rolldown/binding-linux-x64-gnu 1.2.3 — https://rolldown.rs/',
      '- hono 4.13.0 — https://hono.dev',
      '- lightningcss-linux-x64-musl 1.0.0 — https://lightningcss.dev',
      '',
      'Total: 4 packages.',
    ].join('\n')
    assert.equal(noticesBodyForCompare(macos), noticesBodyForCompare(linuxCi))
  })

  it('keeps seeing a real change hidden among host-gated packages', () => {
    const before = [
      '# Third-party notices',
      '- @esbuild/darwin-arm64 0.28.1 — https://esbuild.github.io',
      '- hono 4.13.0 — https://hono.dev',
    ].join('\n')
    const after = [
      '# Third-party notices',
      '- @esbuild/linux-x64 0.28.1 — https://esbuild.github.io',
      '- hono 4.14.0 — https://hono.dev',
    ].join('\n')
    assert.notEqual(noticesBodyForCompare(before), noticesBodyForCompare(after))
  })
})

describe('isPlatformNativeName', () => {
  it('recognises host-gated packages', () => {
    for (const name of [
      '@esbuild/darwin-arm64',
      '@esbuild/linux-x64',
      '@rolldown/binding-linux-arm64-gnu',
      '@rolldown/binding-linux-arm64-musl',
      '@rolldown/binding-win32-x64-msvc',
      '@rolldown/binding-linux-arm-gnueabihf',
      'lightningcss-linux-x64-musl',
      '@napi-rs/canvas-linux-arm64-musl',
      'fsevents',
    ]) {
      assert.equal(isPlatformNativeName(name), true, `${name} should be host-gated`)
    }
  })

  it('spares ordinary packages, including the parents of native binaries', () => {
    for (const name of [
      'hono',
      'react',
      '@kenelafia/core',
      'esbuild',
      'rolldown',
      'lightningcss',
      '@scope/linux-utils',
      'my-linux-x64-tool-extra',
    ]) {
      assert.equal(isPlatformNativeName(name), false, `${name} should be compared`)
    }
  })
})

describe('generate-third-party-notices — live smoke', () => {
  it('produces a non-empty notice even when an orphan store path is injected', () => {
    const realStore = resolveStoreDir({}, root)
    assert.ok(realStore, 'need an installed store to smoke-test licenses')
    const result = spawnSync(process.execPath, [script], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        // Orphan store path must not override PNPM_STORE pin.
        pnpm_config_store_dir: '/nonexistent/builds/.pnpm-store',
        // Pin to the store this checkout actually installed into.
        PNPM_STORE: realStore,
      },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /^# Third-party notices/)
    assert.match(result.stdout, /Total: \d+ packages\./)
    const total = Number(/Total: (\d+) packages\./.exec(result.stdout)?.[1] ?? 0)
    assert.ok(total > 10, `expected a real inventory, got ${total}`)
  })
})
