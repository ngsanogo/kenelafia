/** Shared envDir + aliases for clinical and patient Vite configs. */
import path from 'node:path'
import type { AliasOptions } from 'vite'
import {
  apiContractSourcePath,
  omopCdmSourceDir,
  omopCdmSourcePath,
} from '@kenelafia/config/vitest/sources'

const repoRoot = path.resolve(import.meta.dirname, '../..')
const coreSrc = path.join(repoRoot, 'packages/core/src')
const i18nSrc = path.join(repoRoot, 'packages/i18n/src')

/** SSOT for environment variables: `.env` at the monorepo ROOT (VITE_*). */
export const ENV_DIR = repoRoot

export const ALIASES: AliasOptions = [
  { find: /^@\/core\/(.*)$/, replacement: `${coreSrc}/$1` },
  { find: /^@\/i18n\/(.*)$/, replacement: `${i18nSrc}/$1` },
  { find: '@/i18n', replacement: path.join(i18nSrc, 'index.ts') },
  { find: '@', replacement: path.resolve(import.meta.dirname, 'src') },
  { find: '@kenelafia/api-contract', replacement: apiContractSourcePath() },
  // Subpaths before the bare package name (same pattern as the Node vitest preset).
  {
    find: /^@kenelafia\/omop-cdm\/(.+)$/,
    replacement: `${omopCdmSourceDir()}/$1.ts`,
  },
  { find: '@kenelafia/omop-cdm', replacement: omopCdmSourcePath() },
]
