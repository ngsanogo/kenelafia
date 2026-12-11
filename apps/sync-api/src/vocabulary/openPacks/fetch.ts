import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { findMonorepoRoot } from '@kenelafia/config/env'

const VOCABULARY_PACK_DIR_ENV = 'VOCABULARY_PACK_DIR'

export function vocabularyPackDir(cwd = process.cwd()): string {
  const override = process.env[VOCABULARY_PACK_DIR_ENV]?.trim()
  if (override) return override
  const root = findMonorepoRoot(cwd) ?? cwd
  return join(root, 'var', 'vocabulary')
}

export const OPEN_PACKS = {
  icd10cm: {
    packId: 'icd10cm-fy2027',
    vocabularyId: 'ICD10CM',
    vocabularyName: 'ICD-10-CM (CDC/NCHS)',
    sourceUri:
      'https://ftp.cdc.gov/pub/Health_Statistics/NCHS/Publications/ICD10CM/2027/icd10cm-code-descriptions-2027.zip',
    sourceVersion: 'FY2027',
    orderFileName: 'icd10cm-order-2027.txt',
  },
  icd10pcs: {
    packId: 'icd10pcs-fy2027',
    vocabularyId: 'ICD10PCS',
    vocabularyName: 'ICD-10-PCS (CMS)',
    sourceUri: 'https://www.cms.gov/files/zip/2027-icd-10-pcs-codes-file.zip',
    sourceVersion: 'FY2027',
    codesFileName: 'icd10pcs_codes_2027.txt',
  },
  hcpcs: {
    packId: 'hcpcs-2026-oct',
    vocabularyId: 'HCPCS',
    vocabularyName: 'HCPCS Level II (CMS — no CPT, no CDT)',
    sourceUri: 'https://www.cms.gov/files/zip/october-2026-alpha-numeric-hcpcs-file.zip',
    sourceVersion: '2026-10',
    /** Glob inside the zip; CMS embeds the publish date in the filename. */
    anwebGlob: 'HCPC*_ANWEB_*.txt',
  },
  ndc: {
    packId: 'ndc-fda',
    vocabularyId: 'NDC',
    vocabularyName: 'National Drug Code (FDA product file)',
    sourceUri: 'https://www.accessdata.fda.gov/cder/ndctext.zip',
    sourceVersion: 'fda-current',
    productFileName: 'product.txt',
  },
  cvx: {
    packId: 'cvx-cdc',
    vocabularyId: 'CVX',
    vocabularyName: 'CDC Vaccine Administered (CVX)',
    sourceUri: 'https://www2.cdc.gov/vaccines/iis/iisstandards/downloads/CVX.txt',
    sourceVersion: 'cdc-current',
    fileName: 'CVX.txt',
  },
} as const

export async function fetchOpenVocabularyPacks(dir = vocabularyPackDir()): Promise<{
  icd10cmPath: string
  icd10pcsPath: string
  hcpcsPath: string
  ndcPath: string
  cvxPath: string
}> {
  mkdirSync(dir, { recursive: true })
  const icdDir = join(dir, 'icd10cm')
  mkdirSync(icdDir, { recursive: true })
  const pcsDir = join(dir, 'icd10pcs')
  mkdirSync(pcsDir, { recursive: true })
  const hcpcsDir = join(dir, 'hcpcs')
  mkdirSync(hcpcsDir, { recursive: true })
  const ndcDir = join(dir, 'ndc')
  mkdirSync(ndcDir, { recursive: true })
  const zipPath = join(icdDir, 'icd10cm-code-descriptions-2027.zip')
  const orderPath = join(icdDir, OPEN_PACKS.icd10cm.orderFileName)
  const pcsZipPath = join(pcsDir, '2027-icd-10-pcs-codes-file.zip')
  const pcsPath = join(pcsDir, OPEN_PACKS.icd10pcs.codesFileName)
  const hcpcsZipPath = join(hcpcsDir, 'october-2026-alpha-numeric-hcpcs-file.zip')
  const ndcZipPath = join(ndcDir, 'ndctext.zip')
  const ndcPath = join(ndcDir, OPEN_PACKS.ndc.productFileName)
  const cvxPath = join(dir, OPEN_PACKS.cvx.fileName)

  if (!existsSync(orderPath)) {
    await downloadFile(OPEN_PACKS.icd10cm.sourceUri, zipPath)
    execFileSync('unzip', ['-o', '-j', zipPath, `*/${OPEN_PACKS.icd10cm.orderFileName}`, '-d', icdDir], {
      stdio: 'pipe',
    })
    if (!existsSync(orderPath)) {
      throw new Error(`ICD-10-CM order file missing after unzip: ${orderPath}`)
    }
  }

  if (!existsSync(pcsPath)) {
    await downloadFile(OPEN_PACKS.icd10pcs.sourceUri, pcsZipPath)
    execFileSync('unzip', ['-o', '-j', pcsZipPath, OPEN_PACKS.icd10pcs.codesFileName, '-d', pcsDir], {
      stdio: 'pipe',
    })
    if (!existsSync(pcsPath)) {
      throw new Error(`ICD-10-PCS codes file missing after unzip: ${pcsPath}`)
    }
  }

  let hcpcsPath = findHcpcsAnwebFile(hcpcsDir)
  if (!hcpcsPath) {
    await downloadFile(OPEN_PACKS.hcpcs.sourceUri, hcpcsZipPath)
    execFileSync('unzip', ['-o', '-j', hcpcsZipPath, 'HCPC*_ANWEB_*.txt', '-d', hcpcsDir], {
      stdio: 'pipe',
    })
    hcpcsPath = findHcpcsAnwebFile(hcpcsDir)
    if (!hcpcsPath) {
      throw new Error(`HCPCS ANWEB file missing after unzip in ${hcpcsDir}`)
    }
  }

  if (!existsSync(ndcPath)) {
    await downloadFile(OPEN_PACKS.ndc.sourceUri, ndcZipPath)
    execFileSync('unzip', ['-o', '-j', ndcZipPath, OPEN_PACKS.ndc.productFileName, '-d', ndcDir], {
      stdio: 'pipe',
    })
    if (!existsSync(ndcPath)) {
      throw new Error(`NDC product file missing after unzip: ${ndcPath}`)
    }
  }

  if (!existsSync(cvxPath)) {
    await downloadFile(OPEN_PACKS.cvx.sourceUri, cvxPath)
  }

  writeFileSync(
    join(dir, 'README.txt'),
    [
      'Open OMOP vocabulary packs for Kenelafia.',
      'Downloaded automatically by `pnpm vocabulary:fetch`.',
      'Not committed to git. Load with `pnpm vocabulary:load`.',
      '',
      `ICD-10-CM: ${OPEN_PACKS.icd10cm.sourceUri}`,
      `ICD-10-PCS: ${OPEN_PACKS.icd10pcs.sourceUri}`,
      `HCPCS Level II: ${OPEN_PACKS.hcpcs.sourceUri}`,
      `NDC (FDA): ${OPEN_PACKS.ndc.sourceUri}`,
      `CVX: ${OPEN_PACKS.cvx.sourceUri}`,
      '',
      'CPT (AMA) and CDT D codes (ADA) are never loaded from the HCPCS zip — Level II alphanumeric only.',
      'Optional: place an Athena vocabulary CSV bundle (without SNOMED CT) in athena/',
      'and re-run vocabulary:load to import real OMOP concept_ids.',
      '',
    ].join('\n'),
  )

  return { icd10cmPath: orderPath, icd10pcsPath: pcsPath, hcpcsPath, ndcPath, cvxPath }
}

export function findHcpcsAnwebFile(hcpcsDir: string): string | null {
  if (!existsSync(hcpcsDir)) return null
  const match = readdirSync(hcpcsDir)
    .filter((f) => /^HCPC\d{4}_[A-Z]+_ANWEB_\d+\.txt$/i.test(f) || /^HCPC.*_ANWEB_.*\.txt$/i.test(f))
    .sort()
    .at(-1)
  return match ? join(hcpcsDir, match) : null
}

async function downloadFile(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed ${res.status} ${url}`)
  }
  mkdirSync(join(dest, '..'), { recursive: true })
  // Node fetch body is a web stream; pipe via arrayBuffer for reliability on modest files.
  const buf = Buffer.from(await res.arrayBuffer())
  writeFileSync(dest, buf)
}
