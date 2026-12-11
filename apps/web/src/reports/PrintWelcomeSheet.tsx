import type { ReactNode } from 'react'
import type { SiteSummary } from '@kenelafia/api-contract'
import { readSupportContact } from '@kenelafia/i18n/appConfig'
import { S, fmt } from '@/i18n'
import { publicBookingUrl } from '@/booking/publicRoute'
import { QrCode } from '@/ui/common/QrCode'
import { PrintToolbar } from './PrintToolbar'

/** Where the clinical app is served, from the operator's own origin. */
function clinicalAppUrl(origin: string): string {
  return `${origin}/pro/`
}

/**
 * Operator welcome sheet for a new facility. Password is never printed — handed over separately.
 */
export function PrintWelcomeSheet({ site, onClose }: { site: SiteSummary; onClose: () => void }) {
  const origin = window.location.origin
  const appUrl = clinicalAppUrl(origin)
  const support = readSupportContact()
  const supportLines = [
    support.phone ? [S.platform.welcome.supportPhone, support.phone] : null,
    support.whatsapp ? [S.platform.welcome.supportWhatsapp, support.whatsapp] : null,
    support.email ? [S.platform.welcome.supportEmail, support.email] : null,
    support.hours ? [S.platform.welcome.supportHours, support.hours] : null,
  ].filter((line): line is [string, string] => line !== null)

  return (
    <div className="printable fixed inset-0 z-[60] overflow-auto bg-[#ffffff] p-6 text-[#191d1a] sm:p-10">
      <PrintToolbar onPrint={() => window.print()} onClose={onClose} />
      <article className="mx-auto flex max-w-2xl flex-col gap-6">
        <header className="border-b border-[#d3d6cf] pb-4">
          <h1 className="text-xl font-semibold">{S.platform.welcome.title}</h1>
          <p className="mt-1 text-sm">{fmt(S.platform.welcome.intro, { name: site.name })}</p>
        </header>

        <SheetSection title={S.platform.welcome.appTitle}>
          <div className="flex flex-wrap items-start gap-4">
            <QrCode value={appUrl} label={S.platform.welcome.appQr} size={112} />
            <div className="flex min-w-0 flex-col gap-1">
              <p className="font-mono text-base break-all">{appUrl}</p>
              <p className="text-sm text-[#5c635e]">{S.platform.welcome.appHint}</p>
            </div>
          </div>
        </SheetSection>

        <SheetSection title={S.platform.welcome.adminTitle}>
          <p className="font-mono text-base">{site.adminUsername ?? S.platform.welcome.adminNone}</p>
          <p className="text-sm text-[#5c635e]">{S.platform.welcome.passwordHint}</p>
        </SheetSection>

        <SheetSection title={S.platform.welcome.stepsTitle}>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
            {S.platform.welcome.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </SheetSection>

        <SheetSection title={S.platform.welcome.bookingTitle}>
          <p className="font-mono text-base break-all">{publicBookingUrl(site.siteId, origin)}</p>
          <p className="text-sm text-[#5c635e]">{S.platform.welcome.bookingHint}</p>
        </SheetSection>

        <SheetSection title={S.platform.welcome.supportTitle}>
          {supportLines.length > 0 ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {supportLines.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-[#5c635e]">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm">{S.platform.welcome.supportNone}</p>
          )}
        </SheetSection>
      </article>
    </div>
  )
}

function SheetSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold text-[#5c635e]">{title}</h2>
      {children}
    </section>
  )
}
