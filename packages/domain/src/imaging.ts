import type { ImagingModality, ImagingOrder } from './entities'

/**
 * Pure imaging helpers. No I/O; storage stays the internal model. Mirrors `domain/lab.ts` in spirit:
 * small predicates the repo and UI share, so state is derived, never re-implemented.
 */

/** Ordered modality options offered at request time. Labels are resolved in i18n (`imaging.modality*`). */
export const IMAGING_MODALITIES: readonly ImagingModality[] = [
  'radiography',
  'ultrasound',
  'ct-scan',
  'mri',
  'mammography',
  'other',
]

/** A report exists only when the order is `reported` AND carries its nominative signature (fail-closed). */
export function isImagingReported(order: Pick<ImagingOrder, 'status' | 'reportSignature'>): boolean {
  return order.status === 'reported' && order.reportSignature != null
}

/** Cancelled orders drop out of every worklist. */
export function isImagingActive(order: Pick<ImagingOrder, 'status'>): boolean {
  return order.status !== 'cancelled'
}

/** An order still awaiting its signed interpretation (requested or acquired, not yet reported). */
export function isAwaitingReport(order: Pick<ImagingOrder, 'status'>): boolean {
  return order.status === 'requested' || order.status === 'acquired'
}
