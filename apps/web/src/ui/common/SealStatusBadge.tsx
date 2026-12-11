import { ShieldAlert, ShieldCheck } from 'lucide-react'

/**
 * A shield and a word: intact when a document seal still matches the displayed content; a distinct
 * warning when the seal is missing or no longer verifies. The tone only repeats the word. Never treat `validation === 'validated'` / a present seal field
 * as proof — always verify first.
 */
export function SealStatusBadge({
  intact,
  intactLabel,
  brokenLabel,
}: {
  intact: boolean
  intactLabel: string
  brokenLabel: string
}) {
  if (intact) {
    return (
      // Inline, not flex: the word keeps the baseline of the row or line it sits in.
      <span className="text-sm whitespace-nowrap text-ok">
        <ShieldCheck size={16} aria-hidden className="mr-1 inline align-text-bottom" />
        {intactLabel}
      </span>
    )
  }
  return (
    <span className="text-sm font-semibold whitespace-nowrap text-alert">
      <ShieldAlert size={16} aria-hidden className="mr-1 inline align-text-bottom" />
      {brokenLabel}
    </span>
  )
}
