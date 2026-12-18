/** i18n labels on top of `@kenelafia/domain/coverage` (pure, no React). */
import { S } from '@/i18n'
import type { CoverageType, PatientCoverage } from '@kenelafia/domain/entities'
import { isInsuranceCoverage } from '@kenelafia/domain/coverage'
import { moneyText } from '@/ui/common/moneyText'
import { measureText } from '@/clinical/measureText'

export function coverageTypeLabel(type: CoverageType): string {
  const map: Record<CoverageType, string> = {
    'self-pay': S.coverage.typeSelfPay,
    amo: S.coverage.typeAmo,
    mutual: S.coverage.typeMutual,
    program: S.coverage.typeProgram,
    indigent: S.coverage.typeIndigent,
    other: S.coverage.typeOther,
  }
  return map[type]
}

/** Header-badge label (e.g. "AMO · CANAM"). */
export function coverageShortLabel(coverage: PatientCoverage): string {
  if (isInsuranceCoverage(coverage.type) && coverage.payer?.trim()) {
    return `${coverageTypeLabel(coverage.type)} · ${coverage.payer.trim()}`
  }
  return coverageTypeLabel(coverage.type)
}

/** Detail line from entered fields only (`notes` separate); insurer rows include verified/declared. */
export function describeCoverage(coverage: PatientCoverage, currency: string): string {
  const parts: string[] = [coverageTypeLabel(coverage.type)]
  if (coverage.payer?.trim()) parts.push(coverage.payer.trim())
  if (coverage.memberId?.trim()) parts.push(`${S.coverage.memberIdShort} ${coverage.memberId.trim()}`)
  if (coverage.category?.trim()) parts.push(coverage.category.trim())
  if (coverage.ratePercent != null) parts.push(`${measureText(coverage.ratePercent)} %`)
  if (coverage.ceilingXof != null) {
    parts.push(`${S.coverage.ceilingShort} ${moneyText(coverage.ceilingXof, currency)}`)
  }
  if (coverage.directBilling) parts.push(S.coverage.directBillingShort)
  if (coverage.validFrom || coverage.validTo) {
    parts.push(`${S.coverage.validityShort} ${coverage.validFrom ?? '…'} → ${coverage.validTo ?? '…'}`)
  }
  if (isInsuranceCoverage(coverage.type)) {
    parts.push(coverage.verified ? S.coverage.verifiedBadge : S.coverage.declaredBadge)
  }
  return parts.join(' · ')
}
