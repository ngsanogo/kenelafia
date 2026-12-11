/**
 * PWA bundle version for Vite `define`: non-empty `APP_VERSION`, then semver from git tag, then
 * `package.json`.
 */
export function resolveBundleVersion(input: {
  stamped?: string | null | undefined
  gitTag?: string | null | undefined
  packageVersion: string
}): string {
  const stamped = input.stamped?.trim()
  if (stamped) return stripLeadingV(stamped)

  const fromTag = input.gitTag?.trim()
  if (fromTag) {
    const stripped = stripLeadingV(fromTag)
    const match = /^\d+\.\d+\.\d+/.exec(stripped)
    if (match) return match[0]
  }

  return input.packageVersion
}

function stripLeadingV(value: string): string {
  return value.startsWith('v') || value.startsWith('V') ? value.slice(1) : value
}
