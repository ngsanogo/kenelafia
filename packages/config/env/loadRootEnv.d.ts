/** Parse a single `.env` line (KEY=VALUE). Returns null for blanks and comments. */
export function parseEnvLine(line: string): { key: string; value: string } | null

/** Walk upward until `pnpm-workspace.yaml` is found; null outside the monorepo. */
export function findMonorepoRoot(startDir: string): string | null

/**
 * Load monorepo root `.env` into `process.env`.
 * Skips keys already set. No-op if the workspace root or `.env` is missing.
 */
export function loadRootEnv(fromFileUrl?: string | URL): void
