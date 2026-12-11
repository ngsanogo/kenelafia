import { useState } from 'react'
import { Copy, Check } from 'lucide-react'
import { Button } from '@/ui/common/primitives'
import { S } from '@/i18n'

/**
 * Readable, copyable display of a recovery key (encryption at rest). Presentation only:
 * the key is never stored again, only shown on screen once. Reused at enrollment (RecoveryKeyStep)
 * and in Settings (regeneration).
 */
export function RecoveryKeyReveal({ recoveryKey }: { recoveryKey: string }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(recoveryKey)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard unavailable (non-secure context): key remains readable and manually copyable.
    }
  }

  return (
    <div className="flex flex-col items-start gap-3">
      {/* A well: the key is a value to copy by hand, set apart from the sentences around it. */}
      <p
        className="w-full rounded-md bg-fill px-4 py-3 text-center font-mono text-lg font-semibold break-all text-ink select-all"
        data-testid="recovery-key"
      >
        {recoveryKey}
      </p>
      <Button onPress={() => void copy()}>
        {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
        {copied ? S.enrollment.recoveryCopied : S.enrollment.recoveryCopy}
      </Button>
    </div>
  )
}
