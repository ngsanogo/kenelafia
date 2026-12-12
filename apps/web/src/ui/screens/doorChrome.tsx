import type { ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { ChromeUtilities } from '@/app/ChromeUtilities'
import { S } from '@/i18n'

/**
 * Full-screen shell for pre-workspace doors. `brand` uses the public-home fill and product mark;
 * without it, children are centred on the page. Bottom padding keeps fixed install/update banners
 * from covering the primary CTA.
 */
export function CenteredLayout({ children, brand = false }: { children: ReactNode; brand?: boolean }) {
  if (!brand) {
    return (
      <div className="grid min-h-dvh place-items-center bg-page p-4 pb-28">
        <div className="flex w-full justify-center">{children}</div>
      </div>
    )
  }
  return (
    <div className="min-h-dvh bg-fill px-4 py-12 pb-28 sm:py-16">
      <main className="mx-auto flex w-full max-w-lg flex-col gap-8">
        <div className="flex items-center justify-between gap-3">
          <BrandLockup />
          <ChromeUtilities
            languageMenu={S.topBar.languageMenu}
            appearance={{
              menu: S.appearance.title,
              light: S.appearance.light,
              dark: S.appearance.dark,
              system: S.appearance.system,
            }}
          />
        </div>
        {children}
      </main>
    </div>
  )
}

/** The sheet a door's form stands on: a field or a button filled like the paper cannot be seen on it. */
export function DoorCard({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col gap-6 rounded-lg border border-line bg-surface px-5 py-6 shadow-overlay">
      {children}
    </div>
  )
}

export function BrandLockup() {
  return (
    <a
      href="/"
      className="flex items-center gap-2 self-start text-base font-semibold text-accent no-underline transition-colors hover:text-accent-hover"
      aria-label={S.topBar.publicHomeAria}
    >
      <img src="/favicon.svg" alt="" width={28} height={28} className="size-7 shrink-0" />
      {S.app.name}
    </a>
  )
}

export function ScreenTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-xl font-semibold break-words text-ink">{title}</h1>
      {subtitle ? <p className="text-base text-muted">{subtitle}</p> : null}
    </div>
  )
}

export function BackLink({ onPress, children }: { onPress: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="inline-flex min-h-11 items-center gap-2 self-start text-sm text-muted transition-colors hover:text-ink"
    >
      <ArrowLeft size={16} aria-hidden /> {children}
    </button>
  )
}
