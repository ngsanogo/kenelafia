/**
 * Lazy entry to demo code — the only way the app may reach it.
 * Dynamic `import()` keeps the demo seed out of the production entry chunk; a static import
 * anywhere puts it back. `@/demo/config` stays static (flags/credentials only).
 */

/** Provisioning + seeding API; loaded on first use. */
export function loadDemoBootstrap(): Promise<typeof import('./bootstrap')> {
  return import('./bootstrap')
}

/** Seeding orchestrator for the Settings "load demo data" panel. */
export function loadDemoSeed(): Promise<typeof import('@/demo/demoSeed')> {
  return import('@/demo/demoSeed')
}
