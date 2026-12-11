/**
 * Two guards every test suite of the monorepo runs under: the first setup file of every Vitest
 * suite, and `--import`ed by `pnpm test:scripts` (node:test).
 *
 * 1. NO EXTERNAL NETWORK. A test that reaches the internet is slow, flaky and leaks whatever it
 *    sends. `fetch` and DNS resolution refuse any host that is not this machine (`localhost`,
 *    `*.localhost`, loopback addresses), so PostgreSQL, the object store and the preview servers of
 *    the dev stack stay reachable and nothing else is. A suite that fakes a remote service stubs
 *    `fetch` itself, which replaces this guard for that suite only.
 * 2. WARNINGS ARE ERRORS. A Node warning (deprecation, experimental API, listener leak) fails the
 *    run instead of scrolling past: the next Node or library upgrade turns it into a breakage.
 */
import dns from 'node:dns'

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0'])

/** @param {string} host */
function isLocalHost(host) {
  const name = host.toLowerCase()
  return LOOPBACK.has(name) || name.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(name)
}

/** @param {string} host */
function refusal(host) {
  return new Error(
    `tests may not reach ${host}: external network is blocked (packages/config/vitest/guards.js)`,
  )
}

const realFetch = globalThis.fetch
if (typeof realFetch === 'function') {
  globalThis.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw, 'http://localhost')
    if (!isLocalHost(url.hostname)) return Promise.reject(refusal(url.hostname))
    return realFetch(input, init)
  }
}

const realLookup = dns.lookup
dns.lookup = /** @type {typeof dns.lookup} */ (
  /** @param {string} hostname @param {unknown[]} rest */
  (hostname, ...rest) => {
    if (isLocalHost(hostname)) return Reflect.apply(realLookup, dns, [hostname, ...rest])
    const callback = /** @type {(err: Error) => void} */ (rest[rest.length - 1])
    process.nextTick(() => callback(refusal(hostname)))
    return undefined
  }
)
const realPromiseLookup = dns.promises.lookup
dns.promises.lookup = /** @type {typeof dns.promises.lookup} */ (
  /** @param {string} hostname @param {unknown} options */
  (hostname, options) =>
    isLocalHost(hostname)
      ? Reflect.apply(realPromiseLookup, dns.promises, [hostname, options])
      : Promise.reject(refusal(hostname))
)

/**
 * Warnings a dependency raises that this repository cannot remove, each with why it is tolerated.
 * Matched on name AND message, so no other warning slips through behind one of them.
 */
const TOLERATED = [
  // Passkey verification needs @simplewebauthn/server, which probes SubtleCrypto.supports() for
  // ML-DSA-44 when it loads: two warnings, emitted by the server in production too.
  {
    name: 'ExperimentalWarning',
    message: /^The supports Web Crypto API method is an experimental feature/,
  },
  {
    name: 'ExperimentalWarning',
    message: /^The ML-DSA-44 Web Crypto API algorithm is an experimental feature/,
  },
]

process.on('warning', (warning) => {
  if (TOLERATED.some((t) => warning.name === t.name && t.message.test(warning.message))) return
  throw warning
})
