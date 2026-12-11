import { useState } from 'react'
import { Card, NativeSelect } from '@/ui/common/primitives'
import { S, LOCALE_IDS, LOCALE_META, type LocaleId } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { updateSiteSettings } from '@/repo/siteSettings'
import { SaveRow } from '../SaveRow'

/** Facility default UI language — AdminSI only; user Account language still wins. */
export function FacilityLocalePanel({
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
  const [value, setValue] = useState<LocaleId>(site.defaultLocale ?? 'fr')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  async function save() {
    setBusy(true)
    try {
      const updated = await updateSiteSettings(rt.db, { defaultLocale: value }, role)
      onSiteUpdated(updated)
      setSaved(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.settings.facilityLocale} description={S.settings.facilityLocaleHint}>
      <div>
        {/* The section title already says what this is: the select is named by it, not repeated. */}
        <NativeSelect
          id="facility-default-locale"
          aria-label={S.settings.facilityLocale}
          value={value}
          disabled={busy}
          onChange={(e) => {
            setValue(e.target.value as LocaleId)
            setSaved(false)
          }}
          className="sm:max-w-md"
        >
          {LOCALE_IDS.map((id) => (
            <option key={id} value={id}>
              {LOCALE_META[id].label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <SaveRow
        onSave={() => void save()}
        busy={busy}
        saved={saved}
        savedLabel={S.settings.facilityLocaleSaved}
      />
    </Card>
  )
}
