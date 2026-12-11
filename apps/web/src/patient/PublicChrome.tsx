import type { ReactNode } from 'react'
import { ChromeUtilities } from '@/app/ChromeUtilities'
import { accountPath, PROFESSIONALS_PATH } from './route'
import { P } from './strings'

export function PublicChrome({
  children,
  bare = false,
}: {
  children: ReactNode
  /** Nav only above children — home paints its own hero brand. */
  bare?: boolean
}) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-banner border-b border-line bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3">
          <a
            href="/"
            className="inline-flex items-center gap-2 text-base font-semibold tracking-tight text-accent no-underline transition-colors hover:text-accent-hover"
            aria-label={P.home.brandAria}
          >
            <img src="/favicon.svg" alt="" width={28} height={28} className="size-7" />
            {P.home.brand}
          </a>
          <nav className="flex flex-wrap items-center justify-end gap-3 text-sm" aria-label={P.home.nav}>
            <ChromeUtilities languageMenu={P.languageMenu} appearance={P.appearance} />
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={PROFESSIONALS_PATH}
                className="rounded-md border border-edge bg-surface px-3 py-2 font-medium text-ink no-underline transition-colors hover:bg-fill"
              >
                {P.home.professional}
              </a>
              <a
                href={accountPath()}
                className="rounded-md bg-accent px-3 py-2 font-medium text-on-accent no-underline transition-colors hover:bg-accent-hover"
              >
                {P.home.patient}
              </a>
            </div>
          </nav>
        </div>
      </header>
      {bare ? (
        children
      ) : (
        <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-8 px-4 py-6">{children}</main>
      )}
    </div>
  )
}
