import { S } from '@/i18n'

export const VISIT_LAUNCHER_ID = 'patient-visit-launcher'

/**
 * Brings the visit launcher into view just below the sticky identity band. The band's height
 * depends on the patient (flags, coverage) and on the width (its actions wrap on a phone), so the
 * margin is measured, not a fixed class: a fixed one left the launcher's heading under the band.
 */
export function scrollToVisitLauncher() {
  const launcher = document.getElementById(VISIT_LAUNCHER_ID)
  if (!launcher || typeof launcher.scrollIntoView !== 'function') return
  const band = document.querySelector(`section[aria-label="${S.patient.identityBand}"]`)
  const stuckTop = band ? Number.parseFloat(getComputedStyle(band).top) || 0 : 0
  const bandHeight = band?.getBoundingClientRect().height ?? 0
  launcher.style.scrollMarginTop = `${stuckTop + bandHeight + 16}px`
  launcher.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
