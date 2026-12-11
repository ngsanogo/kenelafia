import { useCallback, useState } from 'react'
import { Card } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { PROGRAM_CATALOG } from '@/clinical/catalog'
import type { ProgramId } from '@kenelafia/domain/programs'
import { saveEnabledPrograms } from '@/repo/siteSettings'
import { loadSite } from '@/app/runtime'
import { useLoadEffect } from '@/ui/common/useLoadEffect'
import { SaveRow } from '../SaveRow'

/** Programmes offered on this workstation (encounter reasons). Administrator-only. */
export function ProgramsPanel({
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
  const [enabled, setEnabled] = useState<Set<ProgramId>>(
    new Set(site.enabledPrograms ?? PROGRAM_CATALOG.filter((p) => p.defaultEnabled).map((p) => p.id)),
  )
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  const loadEnabledPrograms = useCallback(async () => {
    const s = await loadSite(rt.db)
    if (s?.enabledPrograms) setEnabled(new Set(s.enabledPrograms))
  }, [rt])

  useLoadEffect(loadEnabledPrograms)

  function toggle(id: ProgramId) {
    setEnabled((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setSaved(false)
  }

  async function save() {
    setBusy(true)
    try {
      const updated = await saveEnabledPrograms(rt.db, [...enabled], role)
      onSiteUpdated(updated)
      setSaved(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={S.settings.programs} description={S.settings.programsHint}>
      <ul className="flex flex-col gap-1">
        {PROGRAM_CATALOG.map((prog) => (
          <li key={prog.id} className="flex items-start gap-3 py-2">
            <input
              id={`prog-${prog.id}`}
              type="checkbox"
              checked={enabled.has(prog.id)}
              onChange={() => toggle(prog.id)}
              className="mt-1 size-4 shrink-0 accent-ink"
            />
            <label htmlFor={`prog-${prog.id}`} className="min-w-0 flex-1 cursor-pointer">
              <span className="block text-sm font-medium text-ink">{prog.frLabel}</span>
              <span className="block text-sm text-muted">
                {prog.specialty} — {prog.frDescription}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <SaveRow onSave={() => void save()} busy={busy} isDisabled={enabled.size === 0} saved={saved} />
    </Card>
  )
}
