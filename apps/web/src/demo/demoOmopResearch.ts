/**
 * Research-consent density so a demo OMOP export is non-empty for the chronic cohort.
 *
 * Eunomia/GiBleed is not loaded into the chart (OMOP is outbound only; ADR 0019). The demo still needs
 * `research` permits on the patients whose conditions, drugs and measurements the export maps —
 * otherwise the DataEngineer ZIP is empty while the clinician UI looks full.
 */
import { SHOWCASE_TEN, type DemoShowcaseTenDeps } from './demoSeedContract'
import { demoMay } from './demoPermission'

/** Patients whose chronic enrichment should appear in a research OMOP extract. */
const RESEARCH_PERMIT_INDEXES = [
  SHOWCASE_TEN.DIOP,
  SHOWCASE_TEN.CAMARA,
  SHOWCASE_TEN.CISSE,
  SHOWCASE_TEN.TRAORE,
  SHOWCASE_TEN.KANTE,
] as const

export async function seedOmopResearchConsents(deps: DemoShowcaseTenDeps): Promise<number> {
  if (!demoMay(deps.ctx, 'clinical:write')) return 0
  let n = 0
  for (const i of RESEARCH_PERMIT_INDEXES) {
    const patient = deps.patients[i]
    if (!patient) continue
    await deps.consent(patient, 'research', 'permit')
    n++
  }
  return n
}
