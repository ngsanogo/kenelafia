// Raster PNG icons from public/*.svg via sharp. iOS/iPad Safari rejects SVG home-screen icons.
import sharp from 'sharp'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pub = path.join(root, 'public')

/** flatten: composites onto teal (iOS ignores apple-touch-icon transparency). */
const TARGETS = [
  { src: 'icon.svg', out: 'apple-touch-icon.png', size: 180, flatten: '#0C7A68' },
  { src: 'icon.svg', out: 'pwa-192.png', size: 192 },
  { src: 'icon.svg', out: 'pwa-512.png', size: 512 },
  { src: 'icon-maskable.svg', out: 'maskable-512.png', size: 512 },
  { src: 'icon.svg', out: 'favicon-48.png', size: 48 },
]

for (const t of TARGETS) {
  const svg = await readFile(path.join(pub, t.src))
  let img = sharp(svg, { density: 512 }).resize(t.size, t.size, {
    fit: 'contain',
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  if (t.flatten) img = img.flatten({ background: t.flatten })
  await img.png().toFile(path.join(pub, t.out))
  console.log(`✓ ${t.out} (${t.size}×${t.size})`)
}
