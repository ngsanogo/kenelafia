import type { ReactNode } from 'react'

export function ConsolePage({ children, narrow = false }: { children: ReactNode; narrow?: boolean }) {
  return (
    <main
      className={`mx-auto flex w-full flex-col gap-6 px-4 py-8 text-sm text-ink sm:px-8 ${narrow ? 'max-w-xl' : ''}`}
    >
      {children}
    </main>
  )
}
