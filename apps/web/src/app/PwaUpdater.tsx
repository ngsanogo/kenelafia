import { useRegisterSW } from 'virtual:pwa-register/react'
import { dropLegacyRootServiceWorkers } from '@/app/dropLegacyRootServiceWorkers'
import { useUnsavedConsultation } from '@/app/unsaved'
import { useConfirm } from '@/ui/common/ConfirmDialog'
import { S } from '@/i18n'
import { BottomBanner, Button } from '@/ui/common/primitives'

/**
 * Registers the service worker and offers an update without ever reloading the app unexpectedly
 * (registerType:'prompt': do not interrupt consultation entry). The user decides when to apply
 * the new version.
 */
export function PwaUpdater() {
  const { dirty } = useUnsavedConsultation()
  const confirm = useConfirm()
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, r) {
      // Heal browsers that still hold a pre-registration scoped to `/`.
      if (navigator.serviceWorker) {
        void dropLegacyRootServiceWorkers(() => navigator.serviceWorker.getRegistrations())
      }
      if (r)
        setInterval(
          () => {
            if (navigator.onLine) void r.update()
          },
          60 * 60 * 1000,
        )
    },
  })

  if (!needRefresh) return null

  async function applyUpdate() {
    if (dirty && !(await confirm({ message: S.pwa.unsavedConfirm, danger: true }))) return
    void updateServiceWorker(true)
  }

  return (
    <BottomBanner>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-ink">{S.pwa.updateReady}</span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="quiet" onPress={() => setNeedRefresh(false)}>
            {S.common.later}
          </Button>
          <Button onPress={() => void applyUpdate()}>{S.pwa.update}</Button>
        </div>
      </div>
    </BottomBanner>
  )
}
