import { useCallback } from 'react'
import type { AppRuntime } from '@/app/runtime'
import { listActivePatientAllergies } from '@/repo/allergies'
import { getCurrentPregnancy } from '@/repo/pregnancy'
import { useLoadable } from '@/ui/common/useLoadable'

/** What the identity band reads beyond the patient row. */
export interface IdentityFlags {
  hasOngoingPregnancy: boolean
  activeAllergyCount: number
}

const NONE: IdentityFlags = { hasOngoingPregnancy: false, activeAllergyCount: 0 }

/**
 * The two facts `PatientIdentityBanner` needs for an imaging request: an ongoing pregnancy (an
 * X-ray is ordered differently for a pregnant patient) and the active allergies. Soft-fail, like the
 * chart's band: a flag that could not be read is left off the band, it does not block the request.
 */
export function useIdentityFlags(rt: AppRuntime, patientId: string | undefined): IdentityFlags {
  const load = useCallback(async (): Promise<IdentityFlags> => {
    if (!patientId) return NONE
    const [pregnancy, allergies] = await Promise.allSettled([
      getCurrentPregnancy(rt.db, rt.repos, patientId),
      listActivePatientAllergies(rt.db, rt.repos, patientId),
    ])
    return {
      hasOngoingPregnancy: pregnancy.status === 'fulfilled' && pregnancy.value !== undefined,
      activeAllergyCount: allergies.status === 'fulfilled' ? allergies.value.length : 0,
    }
  }, [rt, patientId])
  return useLoadable(load).data ?? NONE
}
