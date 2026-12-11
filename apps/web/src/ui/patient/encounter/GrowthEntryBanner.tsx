import type { GrowthEntryAlert } from '@/clinical/growthEntryCheck'
import {
  growthBandLabel,
  growthBmiBandLabel,
  growthEntryAlertTone,
  growthHeadCircBandLabel,
} from '@/clinical/growthLabels'
import { fmt, S } from '@/i18n'
import { StatusNote, type NoteLine } from './StatusNote'

/** Warns at data-entry time when a WHO growth indicator crosses a screening band. */
export function GrowthEntryBanner({ alerts }: { alerts: readonly GrowthEntryAlert[] }) {
  const lines = alerts.map((alert): NoteLine => {
    const band =
      alert.kind === 'weight' || alert.kind === 'weight-length' || alert.kind === 'bmi'
        ? alert.nutrition
        : alert.kind === 'head-circumference'
          ? alert.band
          : alert.stunting
    const label =
      alert.kind === 'bmi'
        ? growthBmiBandLabel(alert.nutrition)
        : alert.kind === 'head-circumference'
          ? growthHeadCircBandLabel(alert.band)
          : growthBandLabel(band)
    const message =
      alert.kind === 'weight'
        ? fmt(S.growth.entryAlert, { z: alert.z.toFixed(2), label })
        : alert.kind === 'height'
          ? fmt(S.growth.entryAlertHeight, { z: alert.z.toFixed(2), label })
          : alert.kind === 'bmi'
            ? fmt(S.growth.entryAlertBmi, { z: alert.z.toFixed(2), label })
            : alert.kind === 'head-circumference'
              ? fmt(S.growth.entryAlertHeadCirc, { z: alert.z.toFixed(2), label })
              : fmt(S.growth.entryAlertWeightLength, { z: alert.z.toFixed(2), label })
    return {
      key: alert.kind,
      level: growthEntryAlertTone(band) === 'error' ? 'alert' : 'warn',
      text: message,
    }
  })
  return <StatusNote label={S.encounter.alertsLabel} lines={lines} />
}
