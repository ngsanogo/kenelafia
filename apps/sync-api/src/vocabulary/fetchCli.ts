#!/usr/bin/env node
/**
 * Download open OMOP vocabulary packs into var/vocabulary/.
 * Usage: pnpm vocabulary:fetch
 */
import { fetchOpenVocabularyPacks, vocabularyPackDir } from './openPacks.js'

const dir = vocabularyPackDir()
process.stdout.write(`Fetching open vocabulary packs into ${dir} …\n`)
const paths = await fetchOpenVocabularyPacks(dir)
process.stdout.write(`ICD-10-CM order file: ${paths.icd10cmPath}\n`)
process.stdout.write(`ICD-10-PCS codes file: ${paths.icd10pcsPath}\n`)
process.stdout.write(`HCPCS Level II ANWEB: ${paths.hcpcsPath}\n`)
process.stdout.write(`NDC product file: ${paths.ndcPath}\n`)
process.stdout.write(`CVX flat file: ${paths.cvxPath}\n`)
process.stdout.write('Done. Next: pnpm vocabulary:load\n')
