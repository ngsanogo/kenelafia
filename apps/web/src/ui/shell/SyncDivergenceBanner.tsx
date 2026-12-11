import { useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { Alert, Button } from '@/ui/common/primitives'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { S } from '@/i18n'
import type { SyncEngineSnapshot } from '@/sync/engine'

/**
 * The server is not the instance this workstation acknowledged its changes to.
 *
 * No "Retry", ever. Every other sync banner offers it, and here it would be the single worst thing
 * to offer: retrying is what pushes this workstation's clinical data at a server that never had it,
 * or pulls a stranger's state over it.
 *
 * The one action is the resolution of a `rollback`, offered only when the caller passes
 * `onResume` (a person who may administer sync): the server is the same one, restored from a
 * backup, and this workstation sends back what it lost (`resumeAfterServerRollback`). A `replaced`
 * server is another server and gets no button at all — the message says what to do away from the
 * screen.
 *
 * Tone `error`, not `warn`: the establishment may be one workstation away from losing records.
 *
 * Rendered ABOVE {@link SyncErrorBanner} and mutually exclusive with it. Two banners about the same
 * subsystem, one saying "retry", would send the operator straight to the harmful gesture.
 */
export function SyncDivergenceBanner({
  sync,
  onResume,
}: {
  sync: SyncEngineSnapshot
  onResume?: () => Promise<unknown>
}) {
  const confirm = useConfirm()
  const [resuming, setResuming] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!sync.divergence) return null

  const message =
    sync.divergence === 'rollback' ? S.syncStatus.divergenceRollback : S.syncStatus.divergenceReplaced
  const resume = sync.divergence === 'rollback' ? onResume : undefined

  async function onPressResume(run: () => Promise<unknown>) {
    if (!(await confirm({ message: S.syncStatus.divergenceResumeConfirm }))) return
    setResuming(true)
    setFailed(false)
    try {
      await run()
    } catch {
      setFailed(true)
    } finally {
      setResuming(false)
    }
  }

  return (
    <Alert tone="error" role="alert" icon={<ShieldAlert size={16} aria-hidden />}>
      <p className="font-semibold">{S.syncStatus.divergenceTitle}</p>
      <p className="mt-1">
        {message} {S.syncStatus.divergenceAdvice}
      </p>
      {resume ? (
        <div className="mt-2 flex flex-col items-start gap-1">
          <Button variant="primary" isPending={resuming} onPress={() => void onPressResume(resume)}>
            {S.syncStatus.divergenceResume}
          </Button>
          {failed ? <p>{S.syncStatus.divergenceResumeFailed}</p> : null}
        </div>
      ) : null}
    </Alert>
  )
}
