/**
 * Resolve a secret from the environment, preferring a FILE reference. Kept free of other config
 * imports so Zod boot validation can share it without a cycle.
 */

import { readFileSync } from 'node:fs'

/**
 * `<NAME>_FILE` points at a file (Docker/Podman/K8s secret under `/run/secrets`)
 * whose TRIMMED contents are the secret; `<NAME>` is the plain inline value when
 * no file ref is given. Throws when `<NAME>_FILE` is set but unreadable.
 */
export function readSecretEnv(name: string): string | undefined {
  const fileRef = process.env[`${name}_FILE`]?.trim()
  if (fileRef) {
    let contents: string
    try {
      contents = readFileSync(fileRef, 'utf8').trim()
    } catch {
      throw new Error(`${name}_FILE is set but its file could not be read: ${fileRef}`)
    }
    return contents === '' ? undefined : contents
  }
  const inline = process.env[name]?.trim()
  return inline === '' ? undefined : inline
}
