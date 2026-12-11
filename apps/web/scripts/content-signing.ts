/**
 * Sign the clinical content pack / manage trust anchors.
 *
 *   pnpm content:keygen  — ECDSA P-256 pair; ADDS public half to trust-anchors.json
 *   pnpm content:sign    — signs embedded content → content-pack.signed.json
 *
 * STOP POINT §7 (security + clinical): a `development` anchor is refused in production. Before any
 * real patient the pack must be signed under a `production` anchor from the ceremony
 * (docs/runbooks/clinical-content-ceremony.md). NEVER produce a 'clinician-approved' manifest of
 * real content without documented clinician validation for the deployment (§7-A). This script allows
 * `--approved-by` only to test tooling on fake content. keygen ADDS anchors and refuses overwrite —
 * so the ceremony runbook can be followed without deleting a production anchor.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  generateSigningKeyPair,
  importPrivateKey,
  keyFingerprint,
  signText,
  SIGNING_ALGORITHM,
} from '@/core/signature'
import {
  buildContentPackPayload,
  contentPackHash,
  manifestSigningInput,
  CONTENT_MANIFEST_FORMAT,
  type ClinicalContentStatus,
  type ContentPackManifest,
} from '@/clinical/contentPack'
import { CONTENT_HEADLINE_VERSION } from '@/clinical/registry'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PRIVATE_KEY_PATH = resolve(ROOT, '.secrets/content-signing-dev.private.jwk.json')
const ANCHORS_PATH = resolve(ROOT, 'src/clinical/trust-anchors.json')
const SIGNED_PACK_PATH = resolve(ROOT, 'src/clinical/content-pack.signed.json')

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n')
}

const ANCHORS_NOTE =
  'Trust anchors for the clinical content packs. purpose=development is refused outside demo/E2E/draft benches. A purpose=production public key is added only after the ceremony in docs/runbooks/clinical-content-ceremony.md.'

interface AnchorFile {
  note?: string
  anchors?: Array<{ label?: unknown; purpose?: unknown; keyId?: unknown; jwk?: unknown }>
}

function readAnchors(): AnchorFile {
  if (!existsSync(ANCHORS_PATH)) return { note: ANCHORS_NOTE, anchors: [] }
  return JSON.parse(readFileSync(ANCHORS_PATH, 'utf8')) as AnchorFile
}

async function keygen(argv: string[]): Promise<void> {
  const args = parseArgs(argv)
  const purpose = args.purpose ?? 'development'
  if (purpose !== 'development' && purpose !== 'production') {
    console.error(`content-signing: unknown --purpose '${purpose}' (development|production)`)
    process.exit(1)
  }
  const year = new Date().getUTCFullYear()
  const label = args.label ?? (purpose === 'production' ? `prod-${year}` : `dev-${year}`)
  const privateKeyPath = args['private-key'] ? resolve(args['private-key']) : PRIVATE_KEY_PATH

  // Never overwrite a private key: silent loss of the key that signed packs in circulation.
  if (existsSync(privateKeyPath)) {
    console.error(
      `content-signing: ${privateKeyPath} already exists — refusing to overwrite a signing key.`,
    )
    console.error('  Pass --private-key <other path>, or move the existing key out of the way first.')
    process.exit(1)
  }

  const file = readAnchors()
  const existing = Array.isArray(file.anchors) ? file.anchors : []
  if (existing.some((a) => a.label === label)) {
    console.error(
      `content-signing: an anchor labelled '${label}' is already embedded — pass --label <other>.`,
    )
    process.exit(1)
  }

  const { publicJwk, privateJwk } = await generateSigningKeyPair()
  const keyId = await keyFingerprint(publicJwk)
  writeJson(privateKeyPath, { keyId, label, purpose, privateJwk })
  // ADD, never replace: file may already carry production + development anchors.
  writeJson(ANCHORS_PATH, {
    note: file.note ?? ANCHORS_NOTE,
    anchors: [...existing, { label, purpose, keyId, jwk: publicOnly(publicJwk) }],
  })
  console.log(`✓ Key pair generated. label=${label} purpose=${purpose} keyId=${keyId}`)
  console.log(`  private → ${privateKeyPath} (never commit it)`)
  console.log(`  public  → ${ANCHORS_PATH} (${existing.length + 1} anchor(s) embedded)`)
  if (purpose === 'production') {
    console.log('')
    console.log('  ⛔ §7-B: this key must have been generated on a controlled, offline machine, and')
    console.log('     its private half placed under dual custody OFF this repository. Record the')
    console.log('     keyId, the date and the custodians — docs/runbooks/clinical-content-ceremony.md.')
  }
}

function publicOnly(jwk: JsonWebKey): JsonWebKey {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }
}

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) out[a.slice(2)] = argv[++i] ?? ''
  }
  return out
}

async function sign(argv: string[]): Promise<void> {
  const args = parseArgs(argv)
  const privateKeyPath = args['private-key'] ? resolve(args['private-key']) : PRIVATE_KEY_PATH
  if (!existsSync(privateKeyPath)) {
    console.error(`content-signing: no signing key at ${privateKeyPath}`)
    console.error('  Generate a development one with `pnpm content:keygen`, or point --private-key')
    console.error('  at the ceremony key (docs/runbooks/clinical-content-ceremony.md).')
    process.exit(1)
  }
  const stored = JSON.parse(readFileSync(privateKeyPath, 'utf8')) as {
    keyId: string
    privateJwk: JsonWebKey
  }
  const privateKey = await importPrivateKey(stored.privateJwk)
  const keyId = await keyFingerprint(stored.privateJwk)

  let approval: ClinicalContentStatus = { status: 'draft' }
  if (args['approved-by']) {
    // Path reserved for testing the tooling — never on real content without §7-A validation.
    approval = {
      status: 'clinician-approved',
      approvedBy: args['approved-by'],
      country: args.country ?? 'ML',
      approvedAt: args['approved-at'] ?? new Date().toISOString().slice(0, 10),
      contentVersion: CONTENT_HEADLINE_VERSION,
    }
    console.warn(
      '⚠️  Writing a "clinician-approved" manifest — FORBIDDEN on real content without a documented clinician validation for the deployment (§7-A).',
    )
  }

  const contentHash = await contentPackHash(buildContentPackPayload())
  const manifest: ContentPackManifest = {
    format: CONTENT_MANIFEST_FORMAT,
    v: 1,
    algorithm: SIGNING_ALGORITHM,
    keyId,
    contentVersion: CONTENT_HEADLINE_VERSION,
    contentHash,
    approval,
    signedAt: new Date().toISOString(),
  }
  const signature = await signText(privateKey, manifestSigningInput(manifest))
  writeJson(SIGNED_PACK_PATH, { manifest, signature })
  console.log(`✓ Pack signed (${approval.status}) with keyId=${keyId} → ${SIGNED_PACK_PATH}`)
  console.log(`  contentHash=${contentHash}`)
}

const command = process.argv[2]
const rest = process.argv.slice(3)
if (command === 'keygen') {
  await keygen(rest)
} else if (command === 'sign') {
  await sign(rest)
} else {
  console.error(
    'Usage: content-signing.ts keygen [--purpose development|production] [--label <name>] [--private-key <path>]',
  )
  console.error(
    '       content-signing.ts sign   [--private-key <path>] [--approved-by "Dr X" --country ML]',
  )
  process.exit(1)
}
