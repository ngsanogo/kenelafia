import { AlertTriangle, CircleAlert } from 'lucide-react'
import type { MatchScore } from '@kenelafia/domain/patientMatch'
import { S } from '@/i18n'

/** How strongly two records resemble each other, and on what: the person decides on the reasons. */
export function DuplicateMatch({ match }: { match: MatchScore }) {
  const exact = match.level === 'exact'
  const Icon = exact ? AlertTriangle : CircleAlert
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1 text-sm">
      <Icon size={16} aria-hidden className={exact ? 'text-alert' : 'text-warn'} />
      <span className={`font-semibold ${exact ? 'text-alert' : 'text-warn'}`}>
        {exact ? S.patient.dupScoreExact : S.patient.dupScoreLikely}
      </span>
      {match.reasons.length ? (
        <span className="text-muted">
          — {match.reasons.map((code) => S.patient.matchReasons[code]).join(', ')}
        </span>
      ) : null}
    </p>
  )
}
