import { useCallback } from 'react'
import { AttachmentsPanel } from '@/ui/attachments/AttachmentsPanel'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { listPatientAttachments } from '@/repo/attachments'

/** Patient attachments — offline, workstation-local in v1. */
export function PatientAttachmentsPanel({
  rt,
  session,
  patientId,
}: {
  rt: AppRuntime
  session: Session
  patientId: string
}) {
  const listAttachments = useCallback(
    () => listPatientAttachments(rt.db, rt.repos, patientId, rt.readGuard),
    [rt, patientId],
  )

  return (
    <AttachmentsPanel
      rt={rt}
      session={session}
      patientId={patientId}
      listAttachments={listAttachments}
    />
  )
}
