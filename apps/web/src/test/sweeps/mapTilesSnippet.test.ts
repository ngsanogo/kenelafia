import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * The directory map's tile relay is written at container start: OpenStreetMap's tile policy lets a
 * relay through only under a User-Agent that names the installation and a contact, so the relay
 * exists only when the operator gives one.
 */
const SCRIPT = path.resolve(import.meta.dirname, '../../../docker-entrypoint.d/45-map-tiles.sh')

let workdir: string | null = null

function snippet(userAgent: string | undefined): string {
  workdir = mkdtempSync(path.join(tmpdir(), 'map-tiles-'))
  const out = path.join(workdir, 'map-tiles.conf')
  const env: Record<string, string> = { ...(process.env as Record<string, string>), MAP_TILES_FILE: out }
  delete env.MAP_TILE_USER_AGENT
  if (userAgent !== undefined) env.MAP_TILE_USER_AGENT = userAgent
  execFileSync('sh', [SCRIPT], { env, stdio: 'pipe' })
  return readFileSync(out, 'utf8')
}

const REFUSED = 'location /map-tiles/ {\n  return 404;\n}\n'

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true })
  workdir = null
})

describe('map tile relay', () => {
  it('relays nothing without an operator User-Agent', () => {
    expect(snippet(undefined)).toBe(REFUSED)
    expect(snippet('')).toBe(REFUSED)
  })

  it('relays nothing under a User-Agent that gives no contact', () => {
    expect(snippet('ExampleHealthDirectory/1.0')).toBe(REFUSED)
  })

  it('refuses a value that could leave the quoted nginx string or name a variable', () => {
    for (const hostile of [
      'Example/1.0 (+https://example.org)"; proxy_pass https://evil.test; #',
      'Example/1.0 (+https://example.org) $remote_addr',
      'Example/1.0 (+https://example.org)\nproxy_pass https://evil.test;',
      'Example/1.0 (+https://example.org) {}',
      `Example/1.0 (+https://example.org) ${'x'.repeat(200)}`,
    ]) {
      expect(snippet(hostile), hostile).toBe(REFUSED)
    }
  })

  it('relays z/x/y tiles under the operator User-Agent, with an e-mail or a web contact', () => {
    for (const ua of [
      'ExampleHealthDirectory/1.0 (+https://example.org/contact)',
      'ExampleHealthDirectory/1.0 (ops@example.org)',
    ]) {
      const conf = snippet(ua)
      expect(conf).toContain(`proxy_set_header User-Agent "${ua}";`)
      expect(conf).toContain('location ~ "^/map-tiles/([0-9]{1,2})/([0-9]{1,7})/([0-9]{1,7})\\.png$" {')
      expect(conf).toContain('proxy_pass https://$osm_host/$1/$2/$3.png;')
      // Any other path under /map-tiles/ never reaches the tile server.
      expect(conf).toContain(REFUSED)
    }
  })

  it('lets the tile servers’ caching headers through and keeps credentials home', () => {
    const conf = snippet('ExampleHealthDirectory/1.0 (+https://example.org/contact)')
    expect(conf).not.toMatch(/add_header|expires|proxy_hide_header Cache-Control/)
    expect(conf).toContain('proxy_set_header Cookie "";')
    expect(conf).toContain('proxy_set_header Authorization "";')
  })
})
