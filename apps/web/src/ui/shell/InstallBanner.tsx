import { useEffect, useState } from 'react'
import { Share, ShieldAlert } from 'lucide-react'
import type { StorageStatus } from '@/app/persist'
import { isAppInstalled, isIosSafari } from '@/app/install'
import { S } from '@/i18n'
import { BottomBanner, Button } from '@/ui/common/primitives'

/**
 * Banner prompting app installation (A2HS). Shows ONLY when the app is not installed AND storage
 * persistence is not granted — exactly the eviction-risk case (typically iPad Safari not installed).
 * Captures `beforeinstallprompt` on Chromium for a real install button; otherwise guides manual
 * install (iOS: Share → home screen). The user can snooze (remembered) without ever blocking work.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const DISMISS_KEY = 'kenelafia:install-dismissed'

export function InstallBanner({ storage }: { storage: StorageStatus | null }) {
  const [installed, setInstalled] = useState(() => isAppInstalled())
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null)
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1'
    } catch {
      return false
    }
  })

  useEffect(() => {
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault()
      setDeferred(e as BeforeInstallPromptEvent)
    }
    const onInstalled = () => {
      setInstalled(true)
      setDeferred(null)
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  if (installed || dismissed || !storage || storage.persisted) return null

  const dismiss = () => {
    setDismissed(true)
    try {
      localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* storage unavailable: banner will reappear on next launch, not critical */
    }
  }

  const install = () => {
    if (!deferred) return
    void deferred.prompt()
    void deferred.userChoice.finally(() => setDeferred(null))
  }

  return (
    <BottomBanner role="dialog" aria-label={S.install.title}>
      <p className="flex items-start gap-2 text-sm text-ink">
        <span className="flex h-5 shrink-0 items-center">
          <ShieldAlert size={16} className="text-warn" aria-hidden />
        </span>
        {S.install.body}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {deferred ? (
          <Button onPress={install}>{S.install.install}</Button>
        ) : isIosSafari() ? (
          <p className="inline-flex flex-wrap items-center gap-1 text-sm text-muted">
            <Share size={14} aria-hidden />
            {S.install.iosHint}
          </p>
        ) : (
          <p className="text-sm text-muted">{S.install.browserHint}</p>
        )}
        <Button variant="quiet" onPress={dismiss} className="ml-auto">
          {S.install.later}
        </Button>
      </div>
    </BottomBanner>
  )
}
