/**
 * Links demo person account `aissata` to Konaté after clinical seed + sync (UUID is mint-time).
 * Person row itself comes from `ensureDemoPersonAccount` on the demo server.
 */
import type { Repositories } from '@/repo/repositories'
import { FacilityHttpError, linkPatientAccount } from '@/api/facility'
import { DEMO_PERSON_CREDENTIALS } from './config'
import { isSeededDemoPatient } from '@kenelafia/domain/demoData'

/** Konaté hero — phone and name from `DEMO_PATIENTS` (packages/domain). */
const KONATE_PHONE = '+223 00 21 43 08'

/**
 * Attach Aïssata Konaté to the person account.
 * No-op when no server (Playwright preview) or Konaté is missing.
 */
export async function ensureDemoPatientLink(
  repos: Repositories,
  siteId: string,
): Promise<{ linked: boolean; patientId?: string }> {
  const patients = await repos.patients.listActive()
  const konate = patients.find(
    (p) => isSeededDemoPatient(p.adminNotes) && p.family === 'Konaté' && p.given[0] === 'Aïssata',
  )
  // Phone fallback if display name drifts in a partial seed.
  const byPhone =
    konate ?? patients.find((p) => isSeededDemoPatient(p.adminNotes) && p.phone === KONATE_PHONE)
  if (!byPhone) return { linked: false }

  try {
    await linkPatientAccount(siteId, byPhone.id, DEMO_PERSON_CREDENTIALS.login)
    return { linked: true, patientId: byPhone.id }
  } catch (err) {
    // Idempotent: already linked, or a prior bootstrap won the race.
    if (
      err instanceof FacilityHttpError &&
      (err.code === 'ecosystem.link_conflict' || err.code === 'ecosystem.not_linked')
    ) {
      // link_conflict = another person owns the chart; not_linked = not on server yet.
      if (err.code === 'ecosystem.link_conflict') throw err
      return { linked: false, patientId: byPhone.id }
    }
    // unknown_account: server has not provisioned `aissata` yet — surface loudly.
    throw err
  }
}
