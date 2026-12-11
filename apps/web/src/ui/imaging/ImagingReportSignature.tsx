import { useEffect, useState } from 'react'
import { ShieldCheck, ShieldAlert } from 'lucide-react'
import { S, fmt } from '@/i18n'
import { formatRecordedDay } from '@/ui/agenda/agendaFormat'
import type { ImagingOrder } from '@kenelafia/domain/entities'
import { verifyImagingReport } from '@/repo/imaging'

/**
 * The signature line under a signed radiology report — but only after recomputing the integrity
 * seal, never assuming it (mirrors `SignedReportView`).
 *
 * §7 — `reportConclusion`/`reportFindings` are sealed, not clearKeys, so a DEK-holding insider can
 * rewrite them inside `enc`; the server cannot police that and `hydrate` does not strip them. The
 * hash recomputation here is the only thing that stops a forged conclusion from being displayed
 * under the signatory's name as if authentic. A green attestation on tampered text is worse than
 * none: it turns an absence of control into a signature.
 *
 * `checking` shows a neutral line, never the green shield — so a slow verification cannot flash a
 * false attestation before the result lands.
 */
export function ImagingReportSignature({ order }: { order: ImagingOrder }) {
  const sig = order.reportSignature
  const [integrity, setIntegrity] = useState<'checking' | 'intact' | 'broken'>('checking')

  useEffect(() => {
    let cancelled = false
    verifyImagingReport(order)
      .then((ok) => {
        if (!cancelled) setIntegrity(ok ? 'intact' : 'broken')
      })
      // Fail-closed: a verification that throws is not a verification that passed.
      .catch(() => {
        if (!cancelled) setIntegrity('broken')
      })
    return () => {
      cancelled = true
    }
  }, [order])

  if (!sig) return null

  if (integrity === 'broken') {
    return (
      <p className="flex items-start gap-1 text-sm font-semibold text-alert">
        <span className="flex h-5 shrink-0 items-center">
          <ShieldAlert size={16} aria-hidden />
        </span>{' '}
        {S.imaging.integrityBroken}
      </p>
    )
  }

  const signedBy = fmt(S.imaging.signedBy, {
    name: sig.signatoryName,
    date: formatRecordedDay(sig.signedAt),
  })
  return (
    <p
      className={`flex items-start gap-1 text-sm ${integrity === 'intact' ? 'text-ink' : 'text-muted'}`}
    >
      <span className="flex h-5 shrink-0 items-center">
        <ShieldCheck size={16} aria-hidden />
      </span>{' '}
      {signedBy}
    </p>
  )
}
