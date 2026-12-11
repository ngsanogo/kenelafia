import { ResearchConsentPanel } from '@/ui/research/ResearchConsentPanel'
import { CohortPanel } from '@/ui/research/CohortPanel'
import { ReidentifyPanel } from '@/ui/research/ReidentifyPanel'
import { sessionCan } from '@/auth/session'
import { S } from '@/i18n'
import type { ModuleScreenProps } from '@/ui/modules/contract'

/**
 * Research module. `research:read` gates the tab; `research:reidentify` gates only the
 * re-identification panel (find a patient behind a pseudonym).
 */
export function ResearchScreen({ rt, session }: ModuleScreenProps) {
  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-xl font-semibold text-ink">{S.nav.research}</h1>
      <ResearchConsentPanel rt={rt} />
      <CohortPanel rt={rt} session={session} />
      {sessionCan(session, 'research:reidentify') ? <ReidentifyPanel rt={rt} session={session} /> : null}
    </div>
  )
}
