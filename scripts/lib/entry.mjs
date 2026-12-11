import { fileURLToPath, pathToFileURL } from 'node:url'

/** Repository root — this file sits at `<root>/scripts/lib/`. */
export const ROOT = fileURLToPath(new URL('../..', import.meta.url))

/** True when `url` is the module Node was asked to run (so a test can import a script safely). */
export function isEntryPoint(url) {
  return Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === url
}
