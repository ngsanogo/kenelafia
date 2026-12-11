import type { ReactNode } from 'react'
import { S, fmt } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { printAndAudit, type PrintTarget } from './printAudit'
import { PrintToolbar } from './PrintToolbar'

/** Paper size for `@page` — clinical docs A4; till receipts A5. */
export type PrintPageSize = 'A4' | 'A5'

/**
 * Shared print shell: `.printable` overlay, browser Save as PDF (no library). Default A4;
 * pass `pageSize="A5"` for till receipts so the print dialog picks half-size paper.
 */
export function PrintDocument({
  site,
  title,
  onClose,
  generatedAt,
  landscape = false,
  pageSize = 'A4',
  children,
  footer,
  productLine = true,
  patient,
}: {
  site: SiteSingleton
  title: string
  onClose: () => void
  /**
   * Issue date under the title (day or instant). Formatted once as the workstation's local day
   * with year — prescriptions are read long after the issue year.
   */
  generatedAt?: string
  landscape?: boolean
  /** `@page` size. A5 for till receipts only; everything else A4. */
  pageSize?: PrintPageSize
  children: ReactNode
  /** Additional footer content (e.g. signature block). */
  footer?: ReactNode
  /**
   * Product line under the footer. Till receipts omit it: the paper names the facility (header),
   * not the software.
   */
  productLine?: boolean
  /** When set, the print audit names the dossier so a supervisor can query it. */
  patient?: PrintTarget
}) {
  const contact = [site.address, site.city, site.phone].filter(Boolean).join(' · ')
  const pageClass = pageSize === 'A5' ? ' printable--a5' : landscape ? ' printable--landscape' : ''
  // A5 preview hugs receipt width so the on-screen sheet matches the printed half-page.
  const articleWidth = pageSize === 'A5' ? 'max-w-md' : 'max-w-3xl'
  const titleClass = pageSize === 'A5' ? 'text-lg font-semibold' : 'text-lg font-semibold'
  return (
    <div
      className={`printable${pageClass} fixed inset-0 z-[60] overflow-auto bg-[#ffffff] p-6 text-[#191d1a] sm:p-10`}
      data-page-size={pageSize}
    >
      <PrintToolbar
        onPrint={() => printAndAudit(pageSize === 'A5' ? 'receipt' : 'document', patient)}
        onClose={onClose}
      />

      <article className={`mx-auto ${articleWidth}`}>
        <header className="mb-6 flex items-baseline justify-between gap-4 border-b border-[#d3d6cf] pb-4">
          <div>
            <p className="text-sm font-semibold text-[#191d1a]">{site.name}</p>
            {contact ? <p className="mt-1 text-xs text-[#5c635e]">{contact}</p> : null}
          </div>
          <div className="text-right">
            <h1 className={titleClass}>{title}</h1>
            {generatedAt ? (
              <p className="mt-1 text-xs text-[#5c635e]">
                {fmt(S.documents.generatedOn, { date: formatRecordedDate(generatedAt) })}
              </p>
            ) : null}
          </div>
        </header>

        {children}

        {footer || productLine ? (
          <footer className="mt-8 border-t border-[#d3d6cf] pt-3 text-xs text-[#868d88]">
            {footer}
            {productLine ? <p className="mt-1">{S.documents.generatedBy}</p> : null}
          </footer>
        ) : null}
      </article>
    </div>
  )
}
