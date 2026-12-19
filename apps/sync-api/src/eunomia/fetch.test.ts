import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { eunomiaDir, fetchEunomiaGiBleed } from './fetch.js'

describe('eunomia fetch bounds', () => {
  const dirs: string[] = []
  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  it('resolves an explicit folder over the default var/eunomia path', () => {
    expect(eunomiaDir('/tmp/eunomia-override')).toBe('/tmp/eunomia-override')
  })

  it('refuses a download whose Content-Length exceeds the zip bound', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'eunomia-'))
    dirs.push(dir)
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-length': String(60 * 1024 * 1024) })
      res.end('x')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('no listen address')
    try {
      await expect(
        fetchEunomiaGiBleed(dir, { force: true, url: `http://127.0.0.1:${addr.port}/GiBleed.zip` }),
      ).rejects.toThrow(/exceeds/)
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      )
    }
  })
})
