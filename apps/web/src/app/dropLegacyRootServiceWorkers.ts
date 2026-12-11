/**
 * Drop clinical service-worker registrations whose scope is the whole origin.
 *
 * A worker scoped to `/` keeps controlling the patient home page even after its script is updated,
 * until site data is cleared — only unregistering it releases that scope. New installs register
 * under `/pro/` only.
 */
export async function dropLegacyRootServiceWorkers(
  getRegistrations: () => Promise<readonly Pick<ServiceWorkerRegistration, 'scope' | 'unregister'>[]>,
): Promise<void> {
  const registrations = await getRegistrations()
  await Promise.all(
    registrations
      .filter((registration) => {
        try {
          return new URL(registration.scope).pathname === '/'
        } catch {
          return false
        }
      })
      .map((registration) => registration.unregister()),
  )
}
