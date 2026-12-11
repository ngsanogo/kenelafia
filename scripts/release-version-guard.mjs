/**
 * semantic-release plugin (`.releaserc.json`): refuses a release whose version is not the one the
 * root `package.json` already says.
 *
 * A release writes nothing to `main` — the rule there asks for a pull request — so the version is
 * set by hand in a pull request before the release runs (docs/runbooks/release.md). This check
 * keeps the tag, the images and `package.json` naming the same version. It runs in a dry run too,
 * so the dry run says which version to set.
 */
import { readFile } from 'node:fs/promises'
import path from 'node:path'

export async function verifyRelease(_pluginConfig, { cwd, nextRelease }) {
  const manifest = JSON.parse(await readFile(path.join(cwd, 'package.json'), 'utf8'))
  if (manifest.version !== nextRelease.version) {
    throw new Error(
      `This release is ${nextRelease.version} but package.json says ${manifest.version}: ` +
        `set "version": "${nextRelease.version}" in a pull request, merge it, then run the release again.`,
    )
  }
}
