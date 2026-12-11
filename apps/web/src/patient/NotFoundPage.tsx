import { useEffect } from 'react'
import { PrivacyFooter } from './PrivacyFooter'
import { PublicChrome } from './PublicChrome'
import { directorySearchPath } from './route'
import { P } from './strings'
import { ButtonLink } from './ui'

export function NotFoundPage() {
  useEffect(() => {
    document.title = P.notFound.title
  }, [])
  return (
    <PublicChrome>
      <section className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold text-ink">{P.notFound.title}</h1>
        <p className="text-ink">{P.notFound.body}</p>
        <ButtonLink tone="primary" href={directorySearchPath({})}>
          {P.directory.title}
        </ButtonLink>
        <a href="/" className="text-sm font-medium text-ink underline underline-offset-2">
          {P.backToHome}
        </a>
      </section>
      <PrivacyFooter controller={null} />
    </PublicChrome>
  )
}
