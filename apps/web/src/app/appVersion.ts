/**
 * Version of the running bundle — a telemetry dimension, not decoration: without it, "crashes
 * went down" cannot be interpreted and "did my fix work?" cannot be answered.
 *
 * Injected at build time by `define` in vite.config.ts (see `resolveBundleVersion`). The fallback
 * is not a default value — it is a marker that the injection did not happen (a bare `tsc`, an
 * unconfigured runner). Reporting `unknown` is honest; a plausible-looking number would not be.
 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.length > 0 ? __APP_VERSION__ : 'unknown'
