import { useState } from 'react'
import type { ModuleId, SiteSummary } from '@kenelafia/api-contract'
import { moduleDependencyField, SELLABLE_MODULE_IDS } from '@kenelafia/api-contract'
import { Button, SectionHeading } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { updatePlatformSiteModules } from '@/api/platform'
import { moduleLabel } from '@/ui/platform/contractLabels'

export function EntitlementChecks({
  selected,
  onChange,
}: {
  selected: ReadonlySet<ModuleId>
  onChange: (next: Set<ModuleId>) => void
}) {
  return (
    <ul className="flex flex-col">
      {SELLABLE_MODULE_IDS.map((id) => (
        <li key={id}>
          <label className="flex min-h-8 items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-ink"
              checked={selected.has(id)}
              onChange={(e) => {
                const next = new Set(selected)
                if (e.target.checked) next.add(id)
                else next.delete(id)
                onChange(next)
              }}
            />
            {moduleLabel(id)}
          </label>
        </li>
      ))}
    </ul>
  )
}

export function SiteEntitlementsEditor({
  site,
  onSaved,
  onError,
}: {
  site: SiteSummary
  onSaved: () => Promise<void>
  onError: () => void
}) {
  const [selected, setSelected] = useState(() => new Set<ModuleId>(site.entitlements))
  const [busy, setBusy] = useState(false)

  async function save() {
    setBusy(true)
    try {
      const moduleFlags: Partial<Record<ModuleId, boolean>> = {}
      for (const id of SELLABLE_MODULE_IDS) {
        if (selected.has(id)) moduleFlags[id] = true
      }
      if (moduleDependencyField(moduleFlags)) {
        onError()
        return
      }
      await updatePlatformSiteModules(site.siteId, moduleFlags)
      await onSaved()
    } catch {
      onError()
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading
        level="h3"
        title={S.platform.console.entitlementsTitle}
        description={S.platform.console.entitlementsHint}
      />
      <EntitlementChecks selected={selected} onChange={setSelected} />
      <Button className="self-start" isDisabled={busy} onPress={() => void save()}>
        {busy ? S.platform.console.entitlementsBusy : S.platform.console.entitlementsSave}
      </Button>
    </section>
  )
}
