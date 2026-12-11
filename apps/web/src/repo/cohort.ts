import type { KenelafiaDB } from '@/repo/db/schema'
import type { ReadGuard } from '@/auth/readGuard'
import type { Repositories } from './repositories'
import { loadPatientBundles, projectCohortSubject } from './researchData'
import { buildCohortPreview, type CohortCriteria, type CohortPreview } from '@/reports/cohort'

/**
 * Projects the database into non-identifying subjects then computes cohort preview.
 * Impure boundary (DB read + "today"); all selection logic stays in the PURE engine
 * `reports/cohort.ts`. Returns COUNTS only — no identity leaves this repository.
 *
 * `now` is injectable for deterministic tests (default: now).
 */
export async function previewCohort(
  db: KenelafiaDB,
  repos: Repositories,
  criteria: CohortCriteria,
  opts: { now?: Date; studyId?: string; readGuard?: ReadGuard } = {},
): Promise<CohortPreview> {
  const at = opts.now ?? new Date()
  const bundles = await loadPatientBundles(db, repos, opts.readGuard)
  const subjects = bundles.map((b) => projectCohortSubject(b, at, opts.studyId))
  return buildCohortPreview(subjects, criteria)
}
