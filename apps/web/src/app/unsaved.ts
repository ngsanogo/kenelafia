import { createContext, useContext } from 'react'

/**
 * In-progress consultation dirty flag (App, PwaUpdater, EncounterScreen). Blocks reload / tab close
 * without warning while CPN data lives only in React memory.
 */
export interface UnsavedConsultation {
  dirty: boolean
  setDirty: (dirty: boolean) => void
}

export const UnsavedConsultationContext = createContext<UnsavedConsultation>({
  dirty: false,
  setDirty: () => {},
})

export function useUnsavedConsultation(): UnsavedConsultation {
  return useContext(UnsavedConsultationContext)
}
