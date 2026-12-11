import { useCallback } from 'react'
import { AttachmentsPanel } from './AttachmentsPanel'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { listEncounterAttachments } from '@/repo/attachments'

/**
 * Documents attached to a single consultation (extension). Mounted in the encounter screen
 * so clinicians can attach external results, letters or photos in clinical context.
 */
export function EncounterAttachmentsPanel({
  rt,
  session,
  patientId,
  encounterId,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
  encounterId: string
}) {
  const listAttachments = useCallback(
    () => listEncounterAttachments(rt.db, rt.repos, encounterId, rt.readGuard),
    [rt, encounterId],
  )

  return (
    <AttachmentsPanel
      rt={rt}
      session={session}
      patientId={patientId}
      encounterId={encounterId}
      subtitle={S.attachments.encounterSubtitle}
      listAttachments={listAttachments}
    />
  )
}
