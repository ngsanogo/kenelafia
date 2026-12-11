import { AlertTriangle } from 'lucide-react'
import type { DbLifecycleEvent } from '@/repo/db/schema'
import { CenteredLayout } from '@/ui/screens/doorChrome'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'

/** Multi-tab notice: database blocked by an old tab, or new version ready (reload). */
export function DbLifecycleNotice({ kind }: { kind: DbLifecycleEvent }) {
  const blocked = kind === 'blocked'
  return (
    <div
      role="alert"
      className="fixed inset-x-0 top-16 z-overlay mx-auto flex max-w-md flex-wrap items-center gap-3 rounded-md bg-surface px-4 py-3 shadow-overlay"
    >
      <span className="flex-1 text-sm text-ink">{blocked ? S.app.dbBlocked : S.app.dbUpdateReady}</span>
      {blocked ? null : <Button onPress={() => window.location.reload()}>{S.app.reload}</Button>}
    </div>
  )
}

export function Splash({ message }: { message?: string }) {
  return (
    <CenteredLayout brand>
      <div className="flex flex-col items-center gap-4 text-center">
        <p className="text-sm text-muted" role="status">
          {message ?? S.app.opening}
        </p>
        <span aria-hidden className="mt-2 size-2 animate-pulse rounded-full bg-accent" />
      </div>
    </CenteredLayout>
  )
}

function isStorageBootFailure(message: string): boolean {
  if (message === S.app.storageError) return true
  if (message === S.errors.dbOpenTimeout) return true
  return /IndexedDB|Dexie|QuotaExceeded|storage/i.test(message)
}

export function Fatal({ message, onDemoReset }: { message: string; onDemoReset?: () => void }) {
  const needsHttps =
    /randomUUID|WEB_CRYPTO_UNAVAILABLE|secure context/i.test(message) ||
    (typeof globalThis.isSecureContext === 'boolean' && !globalThis.isSecureContext)
  const contentPack = message === S.errors.contentPackUnapproved
  const storage = !needsHttps && !contentPack && isStorageBootFailure(message)
  const title = needsHttps
    ? S.app.httpsRequired
    : contentPack
      ? S.app.contentPackError
      : storage
        ? S.app.storageError
        : S.app.bootError

  return (
    <CenteredLayout>
      <div role="alert" className="flex w-full max-w-md flex-col items-start gap-4">
        <h1 className="flex items-start gap-2 text-xl font-semibold text-ink">
          <span className="flex h-9 shrink-0 items-center">
            <AlertTriangle size={20} className="text-alert" aria-hidden />
          </span>
          {title}
        </h1>
        <p className="text-base text-muted">{needsHttps ? S.app.httpsHint : message}</p>
        {storage ? <p className="text-sm text-muted">{S.app.storageHint}</p> : null}
        {onDemoReset ? (
          <Button variant="primary" onPress={onDemoReset}>
            {S.app.demoReset}
          </Button>
        ) : null}
      </div>
    </CenteredLayout>
  )
}
