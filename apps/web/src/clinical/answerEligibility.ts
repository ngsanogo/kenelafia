import { isEligible, type EligibilitySubject } from '@kenelafia/domain/programs'
import type { AnswerDef } from './types'

/**
 * The answers this patient is offered, read from each answer's signed `offeredTo` (absent: everyone).
 * Already-chosen answers stay listed so a recorded value is never hidden for correction.
 */
export function offeredAnswers(
  answers: readonly AnswerDef[],
  subject: EligibilitySubject | undefined,
  at: Date,
  chosen: readonly string[] = [],
): AnswerDef[] {
  if (!subject) return [...answers]
  return answers.filter((a) => chosen.includes(a.code) || isEligible(a.offeredTo, subject, at))
}
