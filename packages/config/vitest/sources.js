import path from 'node:path'
import { fileURLToPath } from 'node:url'

const packageDir = path.dirname(fileURLToPath(import.meta.url))

/** TypeScript sources — no dist/ build required for Vitest. */
export function apiContractSourcePath() {
  return path.resolve(packageDir, '../../api-contract/src/index.ts')
}

export function omopCdmSourceDir() {
  return path.resolve(packageDir, '../../omop-cdm/src')
}

export function omopCdmSourcePath() {
  return path.join(omopCdmSourceDir(), 'index.ts')
}
