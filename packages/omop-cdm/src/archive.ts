import { strToU8, unzipSync, zipSync } from 'fflate'
import type { DatePolicy } from './build.js'
import type { CdmCsvFile } from './csv.js'
import type { CodingCoverage } from './codingCoverage.js'
import { CDM_VERSION } from './vocabulary.js'

/**
 * OMOP CDM archive packaging.
 * One ZIP = one CSV per table + MANIFEST.json (traceability, conformance, date policy).
 */

export interface CdmManifest {
  format: 'kenelafia-omop-cdm'
  cdmVersion: typeof CDM_VERSION
  exportedAt: string
  datePolicy: DatePolicy
  tableCounts: Record<string, number>
  studyId?: string
  conformance: { violations: number; conformant: boolean }
  /**
   * Standard-vocabulary coverage of the coded tables — how much of the export the warehouse can map
   * beyond `concept_id = 0`. See `codingCoverage.ts`. A conformant export can still be low-coverage;
   * shipping the number in the manifest keeps that honest for whoever loads the archive.
   */
  codingCoverage: CodingCoverage
  files: string[]
}

export interface CdmArchive {
  filename: string
  bytes: Uint8Array
  manifest: CdmManifest
}

export function buildCdmManifest(input: {
  exportedAt: string
  datePolicy: DatePolicy
  tableCounts: Record<string, number>
  studyId?: string
  violations: number
  codingCoverage: CodingCoverage
  files: CdmCsvFile[]
}): CdmManifest {
  return {
    format: 'kenelafia-omop-cdm',
    cdmVersion: CDM_VERSION,
    exportedAt: input.exportedAt,
    datePolicy: input.datePolicy,
    tableCounts: input.tableCounts,
    studyId: input.studyId,
    conformance: {
      violations: input.violations,
      conformant: input.violations === 0,
    },
    codingCoverage: input.codingCoverage,
    files: input.files.map((f) => f.filename),
  }
}

/** Produces a ZIP archive (CSV at root + MANIFEST.json). */
export function cdmExportToArchive(
  files: CdmCsvFile[],
  manifest: CdmManifest,
  archiveBasename: string,
): CdmArchive {
  const entries: Record<string, Uint8Array> = {}
  for (const file of files) {
    entries[file.filename] = strToU8(file.content)
  }
  entries['MANIFEST.json'] = strToU8(`${JSON.stringify(manifest, null, 2)}\n`)
  return {
    filename: `${archiveBasename}.zip`,
    bytes: zipSync(entries),
    manifest,
  }
}

/** Decompresses an archive (tests / verification). */
export function readZipEntries(bytes: Uint8Array): Record<string, string> {
  const raw = unzipSync(bytes)
  const out: Record<string, string> = {}
  for (const [name, data] of Object.entries(raw)) {
    out[name] = new TextDecoder().decode(data)
  }
  return out
}
