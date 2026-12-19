import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hostMatchers, inspect, traefikLabels } from './check-compose-routing.mjs'

const WEB = `services:
  web:
    labels:
      traefik.enable: 'true'
      traefik.http.routers.web.rule: 'Host(\`\${PUBLIC_DOMAIN:?x}\`)'
      traefik.http.routers.web.middlewares: kenelafia-h
      traefik.http.middlewares.kenelafia-h.headers.frameDeny: 'true'
`
const API = `services:
  api:
    labels:
      traefik.http.routers.api.rule: 'Host(\`\${PUBLIC_DOMAIN:?x}\`) && PathPrefix(\`/api\`)'
      traefik.http.routers.api.middlewares: kenelafia-h,kenelafia-rl
      traefik.http.middlewares.kenelafia-h.headers.frameDeny: 'true'
      traefik.http.middlewares.kenelafia-rl.ratelimit.average: '100'
`
const files = (...texts) => texts.map((text, i) => ({ file: `f${i}.yml`, text }))

test('reads traefik labels and strips single quotes', () => {
  const l = traefikLabels(WEB)
  assert.equal(l.length, 4)
  assert.equal(l[0].value, 'true')
})

test('reads a tab-indented label, a CRLF line, and an unquoted value', () => {
  const text = 'services:\r\n  web:\r\n    labels:\r\n\ttraefik.enable: true\r\n'
  const labels = traefikLabels(text)
  assert.equal(labels.length, 1)
  assert.equal(labels[0].key, 'traefik.enable')
  assert.equal(labels[0].value, 'true')
})

test('a long run of spaces before a label stays linear', () => {
  const text = `services:\n  web:\n    labels:\n${' '.repeat(50_000)}traefik.enable: 'true'\n`
  const started = Date.now()
  const labels = traefikLabels(text)
  assert.equal(Date.now() - started < 200, true)
  assert.equal(labels[0]?.value, 'true')
})

test('a label with no indent, or an empty key, is ignored', () => {
  assert.deepEqual(traefikLabels('traefik.enable: true\n'), [])
  assert.deepEqual(traefikLabels('services:\n  web:\n    labels:\n      traefik.: true\n'), [])
})

test('a complete, scoped, consistent stack is clean', () => {
  assert.deepEqual(inspect(files(WEB, API)), [])
})

test('the same middleware declared on two services in one file is still owned by both', () => {
  assert.deepEqual(inspect(files(`${WEB}${API.replace('services:\n', '')}`)), [])
})

test('a middleware declared only on another service is flagged', () => {
  const f = inspect(files(WEB.replace(/ {6}traefik\.http\.middlewares.*\n/, ''), API))
  assert.ok(f.some((x) => x.includes("this service's labels do not declare")))
  const bad = inspect(files(WEB.replace('kenelafia-h\n', 'kenelafia-missing\n')))
  assert.ok(bad.some((x) => x.includes('kenelafia-missing')))
})

test('an @file middleware is flagged', () => {
  const bad = inspect(files(WEB.replace('kenelafia-h\n', 'security-headers@file\n')))
  assert.ok(bad.some((x) => x.includes('@file')))
})

test('the same middleware declared with different values is flagged', () => {
  const bad = inspect(files(WEB, API.replace("frameDeny: 'true'", "frameDeny: 'false'")))
  assert.ok(bad.some((x) => x.includes('middleware kenelafia-h differs')))
})

test('an unscoped rule is flagged', () => {
  const bad = inspect(files(WEB.replace('Host(`${PUBLIC_DOMAIN:?x}`)', 'PathPrefix(`/`)')))
  assert.ok(bad.some((x) => x.includes('unscoped')))
})

test('a wildcard TLS SAN is flagged', () => {
  const bad = inspect(
    files(`${WEB}      traefik.http.routers.web.tls.domains[0].sans: '*.\${PUBLIC_DOMAIN:?x}'\n`),
  )
  assert.ok(bad.some((x) => x.includes('a wildcard TLS SAN')))
})

test('HostRegexp is flagged', () => {
  const bad = inspect(files(WEB.replace('Host(`${PUBLIC_DOMAIN:?x}`)', 'HostRegexp(`^.+$`)')))
  assert.ok(bad.some((x) => x.includes('HostRegexp — name each host')))
})

test('a traefik service or a published port is flagged', () => {
  const bad = inspect(
    files(`services:
  traefik:
    image: traefik
    ports:
      - '80:80'
`),
  )
  assert.equal(bad.length, 2)
})

test('a profile-gated local router is not the production path', () => {
  const clean = inspect(
    files(`services:
  traefik:
    profiles: [local]
    image: traefik
    ports:
      - '80:80'
`),
  )
  assert.deepEqual(clean, [])
})

const PAIR = (webRule, apiRule) => `services:
  web:
    labels:
      traefik.http.routers.web.rule: '${webRule}'
  sync-api:
    labels:
      traefik.http.routers.sync-api.rule: '${apiRule}'
`
const ROOT_HOST = 'Host(`${PUBLIC_DOMAIN:?x}`)'
const DEMO_HOST = 'Host(`demo.${PUBLIC_DOMAIN:?x}`)'

test('web and sync-api on the same hosts is clean, whatever the order of the terms', () => {
  const clean = inspect(
    files(
      PAIR(`${ROOT_HOST} || ${DEMO_HOST}`, `(${DEMO_HOST} || ${ROOT_HOST}) && PathPrefix(\`/api\`)`),
    ),
  )
  assert.deepEqual(clean, [])
})

test('a host that serves the PWA but not its /api is flagged', () => {
  const bad = inspect(
    files(PAIR(`${ROOT_HOST} || ${DEMO_HOST}`, `${ROOT_HOST} && PathPrefix(\`/api\`)`)),
  )
  assert.ok(bad.some((x) => x.includes('same-origin /api')))
})

test('hostMatchers reads Host and HostRegexp terms', () => {
  assert.equal(
    hostMatchers('Host(`a`) || HostRegexp(`^b$`) && PathPrefix(`/api`)'),
    JSON.stringify(['Host(`a`)', 'HostRegexp(`^b$`)']),
  )
})
