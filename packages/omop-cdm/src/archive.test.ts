import { describe, expect, it } from 'vitest'
import { buildCdmExport, type CdmSourceMeta } from './build.js'
import { cdmExportToCsvFiles } from './csv.js'
import { checkCdmConformance } from './conformance.js'
import { computeCodingCoverage } from './codingCoverage.js'
import { buildCdmManifest, cdmExportToArchive, readZipEntries } from './archive.js'

const META: CdmSourceMeta = { sourceReleaseDate: '2026-07-11', cdmReleaseDate: '2026-07-11' }

describe('OMOP archive', () => {
  it('the ZIP contains every CSV + a conformant MANIFEST', () => {
    const exp = buildCdmExport(
      [
        {
          pseudonym: 'PSN-1',
          gender: 'female',
          birthDate: '1994-03-15',
          eventDates: ['2026-06-01'],
          shiftDays: -10,
        },
      ],
      META,
    )
    const files = cdmExportToCsvFiles(exp)
    const violations = checkCdmConformance(exp)
    const manifest = buildCdmManifest({
      exportedAt: '2026-07-11T12:00:00.000Z',
      datePolicy: 'deidentified',
      tableCounts: { person: 1 },
      violations: violations.length,
      codingCoverage: computeCodingCoverage(exp),
      files,
    })
    const archive = cdmExportToArchive(files, manifest, 'kenelafia-omop-cdm-2026-07-11')
    expect(archive.filename).toBe('kenelafia-omop-cdm-2026-07-11.zip')
    expect(archive.manifest.conformance.conformant).toBe(true)

    const entries = readZipEntries(archive.bytes)
    expect(Object.keys(entries).sort()).toEqual(
      [...files.map((f) => f.filename), 'MANIFEST.json'].sort(),
    )
    const parsed = JSON.parse(entries['MANIFEST.json']) as {
      format: string
      cdmVersion: string
      codingCoverage: { overall: { total: number } }
    }
    expect(parsed.format).toBe('kenelafia-omop-cdm')
    expect(parsed.cdmVersion).toBe('5.4')
    expect(parsed.codingCoverage.overall.total).toBe(0) // this fixture has no coded facts
    expect(entries['person.csv']).toContain('PSN-1')
  })
})
