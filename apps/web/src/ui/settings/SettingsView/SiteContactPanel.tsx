import { useState } from 'react'
import { Lock } from 'lucide-react'
import { Card, Field } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { saveSiteContact } from '@/repo/siteSettings'
import { clearableText } from '@/core/clearableField'
import { parseCoordinate } from '@/ui/common/typedNumber'
import { SaveRow } from '../SaveRow'

/**
 * Facility contact details appear in printed document headers (report, certificates).
 * Administrator-only (RBAC via `saveSiteContact`); a facility without them prints a reduced header.
 */
export function SiteContactPanel({
  rt,
  site,
  canWrite,
  role,
  onSiteUpdated,
}: {
  rt: AppRuntime
  site: SiteSingleton
  canWrite: boolean
  role: Session['user']['role']
  onSiteUpdated: (site: SiteSingleton) => void
}) {
  const [address, setAddress] = useState(site.address ?? '')
  const [city, setCity] = useState(site.city ?? '')
  const [phone, setPhone] = useState(site.phone ?? '')
  const [latitude, setLatitude] = useState(site.latitude != null ? String(site.latitude) : '')
  const [longitude, setLongitude] = useState(site.longitude != null ? String(site.longitude) : '')
  const [locationError, setLocationError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  async function save() {
    const point = parseLocationFields(latitude, longitude, site.latitude, site.longitude)
    if (!point.ok) {
      setLocationError(true)
      return
    }
    setLocationError(false)
    setBusy(true)
    try {
      const updated = await saveSiteContact(
        rt.db,
        {
          // Optional contact lines print on document headers — emptying must clear the store
          // (same stripProtected trap as patient rectification).
          address: clearableText(address, site.address),
          city: clearableText(city, site.city),
          phone: clearableText(phone, site.phone),
          ...point.patch,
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
    <Card title={S.settings.siteContact} description={S.settings.siteContactHint}>
      {!canWrite ? <AdminOnly /> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={S.settings.siteAddress}
          value={address}
          onChange={(v) => {
            setAddress(v)
            setSaved(false)
          }}
          isDisabled={!canWrite}
        />
        <Field
          label={S.settings.siteCity}
          value={city}
          onChange={(v) => {
            setCity(v)
            setSaved(false)
          }}
          isDisabled={!canWrite}
        />
        <Field
          label={S.settings.sitePhone}
          value={phone}
          inputMode="tel"
          onChange={(v) => {
            setPhone(v)
            setSaved(false)
          }}
          isDisabled={!canWrite}
        />
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field
          label={S.settings.siteLatitude}
          value={latitude}
          inputMode="decimal"
          onChange={(v) => {
            setLatitude(v)
            setLocationError(false)
            setSaved(false)
          }}
          isDisabled={!canWrite}
        />
        <Field
          label={S.settings.siteLongitude}
          value={longitude}
          inputMode="decimal"
          onChange={(v) => {
            setLongitude(v)
            setLocationError(false)
            setSaved(false)
          }}
          isDisabled={!canWrite}
        />
      </div>
      <p className="mt-2 text-sm text-muted">{S.settings.siteLocationHint}</p>
      {locationError ? <p className="text-sm text-alert">{S.settings.siteLocationInvalid}</p> : null}
      <SaveRow onSave={() => void save()} busy={busy} isDisabled={!canWrite} saved={saved} />
    </Card>
  )
}

/**
 * Both coordinates, both cleared, or no change — never a lone value.
 * `null` in the patch clears a published point on the server.
 */
export function parseLocationFields(
  latitudeText: string,
  longitudeText: string,
  previousLat: number | undefined,
  previousLng: number | undefined,
): { ok: true; patch: { latitude?: number | null; longitude?: number | null } } | { ok: false } {
  const latRaw = latitudeText.trim()
  const lngRaw = longitudeText.trim()
  if (latRaw === '' && lngRaw === '') {
    if (previousLat != null || previousLng != null) {
      return { ok: true, patch: { latitude: null, longitude: null } }
    }
    return { ok: true, patch: {} }
  }
  if (latRaw === '' || lngRaw === '') return { ok: false }
  const latitude = parseCoordinate(latRaw)
  const longitude = parseCoordinate(lngRaw)
  if (latitude === undefined || latitude < -90 || latitude > 90) return { ok: false }
  if (longitude === undefined || longitude < -180 || longitude > 180) return { ok: false }
  if (latitude === previousLat && longitude === previousLng) return { ok: true, patch: {} }
  return { ok: true, patch: { latitude, longitude } }
}

/** Administrator-only note (write blocked by RBAC): a lock and the sentence that says why. */
function AdminOnly() {
  return (
    <p className="mb-4 flex items-center gap-2 text-sm text-muted">
      <Lock size={16} aria-hidden className="shrink-0" /> {S.settings.adminOnly}
    </p>
  )
}
