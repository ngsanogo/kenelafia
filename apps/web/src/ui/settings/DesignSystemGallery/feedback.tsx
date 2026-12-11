import { AlertTriangle, CalendarPlus, CircleCheck, Info, type LucideIcon } from 'lucide-react'
import { Alert, Badge, Button, EmptyState, type AlertTone, type BadgeTone } from '@/ui/common/primitives'
import { ChartSkeleton, ListSkeleton } from '@/ui/common/ListSkeleton'
import { PatientIdentityBanner } from '@/ui/patient/PatientIdentityBanner'
import { S } from '@/i18n'
import type { Patient } from '@kenelafia/domain/entities'
import { Specimen } from './galleryChrome'

/** Synthetic chart row for the identity band — never a real patient. */
const SAMPLE_PATIENT = {
  id: 'gallery-sample',
  siteId: 'gallery',
  family: 'Diallo',
  given: ['Ada'],
  gender: 'female',
  birthDate: '1992-04-12',
  birthDatePrecision: 'day',
  birthDateEstimated: false,
  readableId: 'CDB-GALLERY',
  provisionalIdentity: false,
  active: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  schemaVersion: 1,
} as Patient

const ALERT_TONES: readonly { tone: AlertTone; icon: LucideIcon; text: () => string }[] = [
  { tone: 'info', icon: Info, text: () => S.designGallery.alertInfo },
  { tone: 'warn', icon: AlertTriangle, text: () => S.designGallery.alertWarn },
  { tone: 'error', icon: AlertTriangle, text: () => S.designGallery.alertError },
  { tone: 'success', icon: CircleCheck, text: () => S.designGallery.alertOk },
]

const BADGE_TONES: readonly { tone: BadgeTone; text: () => string }[] = [
  { tone: 'default', text: () => S.designGallery.badgeDefault },
  { tone: 'primary', text: () => S.designGallery.badgePrimary },
  { tone: 'warn', text: () => S.designGallery.badgeWarn },
  { tone: 'error', text: () => S.designGallery.badgeError },
  { tone: 'success', text: () => S.designGallery.badgeSuccess },
]

export function EmptyStateSpecimen() {
  return (
    <EmptyState
      icon={<CalendarPlus size={24} aria-hidden />}
      title={S.designGallery.emptyTitle}
      description={S.designGallery.emptyBody}
      action={<Button>{S.designGallery.emptyAction}</Button>}
    />
  )
}

export function LoadingSpecimen() {
  return (
    <div className="grid gap-8 sm:grid-cols-2">
      <Specimen caption={S.designGallery.listSkeleton}>
        <ListSkeleton rows={3} />
      </Specimen>
      <Specimen caption={S.designGallery.chartSkeleton}>
        <ChartSkeleton />
      </Specimen>
    </div>
  )
}

export function PatientBannerSpecimen() {
  return (
    <>
      {/* An h2 here: on a patient screen the band holds the page's h1. */}
      <PatientIdentityBanner
        patient={SAMPLE_PATIENT}
        hasOngoingPregnancy
        activeAllergyCount={1}
        sticky={false}
        headingLevel="h2"
        actions={<Button>{S.encounter.start}</Button>}
      />
    </>
  )
}

export function AlertSpecimen() {
  return (
    <div className="flex flex-col gap-2">
      {ALERT_TONES.map(({ tone, icon: Icon, text }) => (
        <Alert key={tone} tone={tone} role="none" icon={<Icon size={16} aria-hidden />}>
          {text()}
        </Alert>
      ))}
    </div>
  )
}

export function BadgeSpecimen() {
  return (
    <div className="flex flex-wrap gap-2">
      {BADGE_TONES.map(({ tone, text }) => (
        <Badge key={tone} tone={tone}>
          {text()}
        </Badge>
      ))}
    </div>
  )
}
