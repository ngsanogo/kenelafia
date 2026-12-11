import { FileSignature, History, PenLine } from 'lucide-react'
import { S } from '@/i18n'

/*
 * The states of a report, written the same way wherever a report is listed: an icon and a word,
 * the tone only repeating what the word says, on the line's baseline so it reads in a register row
 * (the icon is centred on the word; it has no baseline of its own). The seal's own verdict (intact or broken) is not
 * here: it belongs to `SignedReportView`, which recomputes the seal before showing a shield.
 */

/** Written, not signed yet. */
export function DraftStatus({ label = S.reports.draftBadge }: { label?: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 text-sm font-semibold text-warn">
      <PenLine size={16} className="shrink-0 self-center" aria-hidden /> {label}
    </span>
  )
}

/** Signed — a status read from the record, not an attestation of its integrity. */
export function SignedStatus() {
  return (
    <span className="inline-flex items-baseline gap-1 text-sm text-ink">
      <FileSignature size={16} className="shrink-0 self-center" aria-hidden /> {S.reports.statusFinal}
    </span>
  )
}

/** Replaced by an amendment; the original stays readable and printable. */
export function SupersededStatus() {
  return (
    <span className="inline-flex items-baseline gap-1 text-sm text-muted">
      <History size={16} className="shrink-0 self-center" aria-hidden /> {S.reports.supersededBadge}
    </span>
  )
}
