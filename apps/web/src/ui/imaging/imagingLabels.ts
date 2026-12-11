/**
 * i18n labels for imaging enumerations — SSOT shared by the Imaging module screen and the patient
 * chart panel, so the two never start naming the same exam differently. Pure (no React), like
 * `billing/billingLabels.ts`.
 */
import { S } from '@/i18n'
import type { ImagingModality, ImagingOrderStatus } from '@kenelafia/domain/entities'

export function modalityLabel(m: ImagingModality): string {
  switch (m) {
    case 'radiography':
      return S.imaging.modalityRadiography
    case 'ultrasound':
      return S.imaging.modalityUltrasound
    case 'ct-scan':
      return S.imaging.modalityCtScan
    case 'mri':
      return S.imaging.modalityMri
    case 'mammography':
      return S.imaging.modalityMammography
    case 'other':
      return S.imaging.modalityOther
  }
}

export function imagingStatusLabel(status: ImagingOrderStatus): string {
  switch (status) {
    case 'requested':
      return S.imaging.statusRequested
    case 'acquired':
      return S.imaging.statusAcquired
    case 'reported':
      return S.imaging.statusReported
    case 'cancelled':
      return S.imaging.statusCancelled
  }
}
