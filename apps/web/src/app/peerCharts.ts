import type { AppRuntime } from './runtime'
import { loadActivePatients } from '@/repo/patientIndex'
import { SYNC_APPLIED_EVENT } from '@/sync/syncApplied'
import { reportEvent } from '@/core/observability'

/**
 * Rebuild the patient search index after each sync pull so peer charts stay findable without a
 * new sign-in.
 */
export function followPeerCharts(runtime: AppRuntime): () => void {
  let stopped = false
  const onPeerRows = () => {
    void loadActivePatients(runtime.db, runtime.keyProvider)
      .then(({ patients }) => {
        if (!stopped) runtime.patientIndex.replaceAll(patients)
      })
      .catch((e: unknown) => {
        reportEvent('patient.index_refresh_failed', {
          errorName: e instanceof Error ? e.name : 'Other',
        })
      })
  }
  window.addEventListener(SYNC_APPLIED_EVENT, onPeerRows)
  return () => {
    stopped = true
    window.removeEventListener(SYNC_APPLIED_EVENT, onPeerRows)
  }
}
