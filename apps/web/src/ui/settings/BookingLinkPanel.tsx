import { useState } from 'react'
import { AlertTriangle, Check, Copy, Printer } from 'lucide-react'
import { Button, Card, Alert } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { publicBookingPath, publicBookingUrl, publicProfilePath } from '@/booking/publicRoute'
import { QrCode } from '../common/QrCode'

/**
 * The link a practice gives its patients to book online (`/rdv/<siteId>`).
 *
 * Without it the patient door existed but nobody could reach it: no screen showed the address.
 * The link is built from where this app is served, so it names the facility's own domain.
 * An unverified practice sees the reason instead of a publishable address.
 * Once verified, a QR + print action give the desk a hallway poster without leaving Settings.
 */
export function BookingLinkPanel({ siteId, verified }: { siteId: string; verified: boolean }) {
  const url = publicBookingUrl(siteId, window.location.origin)
  const [copied, setCopied] = useState(false)

  function copy() {
    void navigator.clipboard
      ?.writeText(url)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 2000)
      })
      // A browser that refuses the clipboard still shows the link, selectable, right above.
      .catch(() => setCopied(false))
  }

  function printPoster() {
    window.print()
  }

  return (
    <Card title={S.booking.linkTitle} description={verified ? S.booking.linkHint : undefined}>
      {!verified ? (
        <Alert tone="warn" icon={<AlertTriangle size={16} aria-hidden />}>
          {S.booking.linkUnverified}
        </Alert>
      ) : (
        <div className="flex flex-wrap items-start gap-6">
          <QrCode value={url} label={S.booking.linkQrLabel} size={144} />
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {/* A well: the address is a value to copy, set apart from the sentences around it. */}
            <p className="rounded-md bg-fill px-3 py-2 font-mono text-sm break-all text-ink select-all">
              {url}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button onPress={copy}>
                {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                {copied ? S.booking.linkCopied : S.booking.linkCopy}
              </Button>
              <Button variant="quiet" onPress={printPoster}>
                <Printer size={16} aria-hidden />
                {S.booking.linkPrintPoster}
              </Button>
              <a
                href={publicBookingPath(siteId)}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2 text-sm text-ink underline underline-offset-2"
              >
                {S.booking.linkOpen}
              </a>
              <a
                href={publicProfilePath(siteId)}
                target="_blank"
                rel="noopener noreferrer"
                className="px-2 text-sm text-ink underline underline-offset-2"
              >
                {S.booking.profileOpen}
              </a>
            </div>
          </div>
        </div>
      )}
    </Card>
  )
}
