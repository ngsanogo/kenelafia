import { useState } from 'react'
import { isCallingCode, NATIONAL_ID_NAME_MAX } from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S } from '@/i18n'
import { Alert, Card, Field } from '@/ui/common/primitives'
import { TimeZoneSelect, deviceTimeZone } from '@/ui/common/TimeZoneSelect'
import { updateSiteSettings } from '@/repo/siteSettings'
import { clearableText } from '@/core/clearableField'
import { SaveRow } from './SaveRow'

/**
 * What depends on the facility's country: time zone, calling code, name of the national identity
 * number. The server uses this zone as wall clock for booking, cutoffs
 * and reminders, and refuses online booking until a zone is saved. Unsaved facilities open on the
 * device zone until someone presses Save.
 */
export function FacilityClockPanel({
  rt,
  site,
  role,
  onSiteUpdated,
}: {
  rt: AppRuntime
  site: SiteSingleton
  role: Session['user']['role']
  onSiteUpdated: (site: SiteSingleton) => void
}) {
  const [timeZone, setTimeZone] = useState(site.timeZone ?? deviceTimeZone())
  const [callingCode, setCallingCode] = useState(site.callingCode ?? '')
  const [nationalIdName, setNationalIdName] = useState(site.nationalIdName ?? '')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const callingCodeInvalid = callingCode !== '' && !isCallingCode(callingCode)

  async function save() {
    setBusy(true)
    try {
      const updated = await updateSiteSettings(
        rt.db,
        {
          timeZone,
          ...(callingCode ? { callingCode } : {}),
          nationalIdName: clearableText(nationalIdName, site.nationalIdName),
        },
        role,
      )
      onSiteUpdated(updated)
      setSaved(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.settings.facilityClock} description={S.settings.facilityClockHint}>
      {site.timeZone ? null : <Alert tone="warn">{S.settings.timeZoneMissing}</Alert>}
      <div className="grid gap-4 sm:max-w-md">
        <TimeZoneSelect
          label={S.settings.timeZone}
          value={timeZone}
          onChange={(zone) => {
            setTimeZone(zone)
            setSaved(false)
          }}
          isRequired
        />
        <Field
          label={S.settings.callingCode}
          description={S.settings.callingCodeHint}
          value={callingCode}
          onChange={(value) => {
            setCallingCode(value.replace(/[^+0-9]/g, '').slice(0, 5))
            setSaved(false)
          }}
          errorMessage={callingCodeInvalid ? S.settings.callingCodeInvalid : undefined}
          isInvalid={callingCodeInvalid}
          inputMode="tel"
        />
        <Field
          label={S.settings.nationalIdName}
          description={S.settings.nationalIdNameHint}
          value={nationalIdName}
          onChange={(value) => {
            setNationalIdName(value.replace(/[\p{Cc}\p{Cf}]/gu, ''))
            setSaved(false)
          }}
          maxLength={NATIONAL_ID_NAME_MAX}
          autoComplete="off"
        />
      </div>
      <SaveRow onSave={() => void save()} busy={busy} isDisabled={callingCodeInvalid} saved={saved} />
    </Card>
  )
}
