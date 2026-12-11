import { useCallback } from 'react'
import { AttachmentsPanel } from '@/ui/attachments/AttachmentsPanel'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import { listImagingOrderAttachments } from '@/repo/attachments'

/**
 * Images for one imaging exam — encounter-scoped when the order has an `encounterId`, otherwise
 * patient-level imaging / clinical-photo files only (not the whole documents tab).
 */
export function ImagingOrderAttachmentsPanel({
  rt,
  session,
  order,
}: {
  rt: AppRuntime
  session: Session
  order: Pick<ImagingOrder, 'patientId' | 'encounterId'>
}) {
  const listAttachments = useCallback(
    () =>
      listImagingOrderAttachments(
        rt.db,
        rt.repos,
        { patientId: order.patientId, encounterId: order.encounterId },
        rt.readGuard,
      ),
    [rt, order.patientId, order.encounterId],
  )

  return (
    <AttachmentsPanel
      rt={rt}
      session={session}
      patientId={order.patientId}
      encounterId={order.encounterId}
      subtitle={S.imaging.images}
      defaultCategory="imaging"
      listAttachments={listAttachments}
    />
  )
}
