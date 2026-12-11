import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Card, NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { AGENDA_DEFAULT_END_HOUR, AGENDA_DEFAULT_START_HOUR } from '@kenelafia/api-contract'
import { updateSiteSettings } from '@/repo/siteSettings'
import { SaveRow } from '../SaveRow'

/**
 * Visible agenda window: whole-hour selects, saved as a pair (`start < end` enforced here and
 * again at the server write boundary). Booked appointments outside the window still render — the
 * grid widens for them — so narrowing the hours can never hide an existing booking.
 */
export function AgendaHoursPanel({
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
  const [startHour, setStartHour] = useState(site.agendaStartHour ?? AGENDA_DEFAULT_START_HOUR)
  const [endHour, setEndHour] = useState(site.agendaEndHour ?? AGENDA_DEFAULT_END_HOUR)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const invalid = startHour >= endHour
  const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`

  async function save() {
    setBusy(true)
    try {
      const updated = await updateSiteSettings(
        rt.db,
        { agendaStartHour: startHour, agendaEndHour: endHour },
        role,
      )
      onSiteUpdated(updated)
      setSaved(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.settings.agendaHours} description={S.settings.agendaHoursHint}>
      <div className="grid gap-4 sm:max-w-md sm:grid-cols-2">
        <NativeSelect
          id="agenda-start-hour"
          label={S.settings.agendaStartHour}
          value={String(startHour)}
          disabled={busy}
          className="tabular-nums"
          onChange={(e) => {
            setStartHour(Number(e.target.value))
            setSaved(false)
          }}
        >
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {hourLabel(h)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          id="agenda-end-hour"
          label={S.settings.agendaEndHour}
          value={String(endHour)}
          disabled={busy}
          className="tabular-nums"
          onChange={(e) => {
            setEndHour(Number(e.target.value))
            setSaved(false)
          }}
        >
          {Array.from({ length: 24 }, (_, i) => (
            <option key={i + 1} value={i + 1}>
              {hourLabel(i + 1)}
            </option>
          ))}
        </NativeSelect>
      </div>
      {invalid ? (
        <p className="mt-2 flex items-start gap-1 text-sm text-alert" role="alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          {S.settings.agendaHoursInvalid}
        </p>
      ) : null}
      <SaveRow onSave={() => void save()} busy={busy} isDisabled={invalid} saved={saved} />
    </Card>
  )
}
