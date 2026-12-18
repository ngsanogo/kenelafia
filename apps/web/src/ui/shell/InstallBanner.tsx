import { useEffect, useState } from 'react'
import { Share, ShieldAlert } from 'lucide-react'
import type { StorageStatus } from '@/app/persist'
import { isAppInstalled, isIosSafari } from '@/app/install'
import { S } from '@/i18n'
import { Alert } from '@/ui/common/primitives'
import { NoteAction, NoteLine } from '@/ui/common/NoteAction'

/**
 * Note prompting app installation (A2HS), one line among the workspace's notes: it pushes the screen
 * down, never covers it. Shows ONLY when the app is not installed AND storage persistence is not
 * granted — exactly the eviction-risk case (typically iPad Safari not installed). Captures
 * `beforeinstallprompt` on Chromium for a real install action; otherwise says how to install by hand
 * (iOS: Share → home screen). "Later" is remembered on this device.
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
    <Alert tone="info" icon={<ShieldAlert size={16} className="text-warn" aria-hidden />}>
      <NoteLine
        action={
          <span className="flex shrink-0 flex-wrap items-center gap-4">
            {deferred ? <NoteAction onPress={install}>{S.install.install}</NoteAction> : null}
            <NoteAction onPress={dismiss}>{S.install.later}</NoteAction>
          </span>
        }
      >
        {S.install.body}
        {deferred ? null : (
          <span className="mt-1 flex flex-wrap items-center gap-1 text-muted">
            {isIosSafari() ? <Share size={14} aria-hidden /> : null}
            {isIosSafari() ? S.install.iosHint : S.install.browserHint}
          </span>
        )}
      </NoteLine>
    </Alert>
  )
}
