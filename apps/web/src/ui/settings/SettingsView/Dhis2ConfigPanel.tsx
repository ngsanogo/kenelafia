import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { Card, Field } from '@/ui/common/primitives'
import { S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { updateSiteSettings } from '@/repo/siteSettings'
import { SaveRow } from '../SaveRow'

/**
 * DHIS2 SNIS-export configuration: the deployment-specific org-unit / dataset / dataElement
 * identifiers the export needs, stored on the synced site config. `elementMap` is entered as JSON
 * (a flat "internalKey": "UID" object); invalid JSON is refused rather than stored, so the export
 * never inherits a half-typed map.
 */
export function Dhis2ConfigPanel({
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
  const [orgUnit, setOrgUnit] = useState(site.dhis2Mapping?.orgUnit ?? '')
  const [dataSet, setDataSet] = useState(site.dhis2Mapping?.dataSet ?? '')
  const [elementMapText, setElementMapText] = useState(
    site.dhis2Mapping?.elementMap ? JSON.stringify(site.dhis2Mapping.elementMap, null, 2) : '',
  )
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [invalidMap, setInvalidMap] = useState(false)

  /** Parse the elementMap textarea to a flat string→string record, or `null` when it is not that. */
  function parseElementMap(text: string): Record<string, string> | undefined | null {
    const trimmed = text.trim()
    if (trimmed === '') return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    for (const v of Object.values(parsed as Record<string, unknown>)) {
      if (typeof v !== 'string') return null
    }
    return parsed as Record<string, string>
  }

  async function save() {
    const elementMap = parseElementMap(elementMapText)
    if (elementMap === null) {
      setInvalidMap(true)
      return
    }
    setBusy(true)
    setInvalidMap(false)
    try {
      const updated = await updateSiteSettings(
        rt.db,
        {
          dhis2Mapping: {
            orgUnit: orgUnit.trim() || undefined,
            dataSet: dataSet.trim() || undefined,
            elementMap,
          },
        },
        role,
      )
      onSiteUpdated(updated)
      setSaved(true)
    } finally {
      setBusy(false)
    }
  }

  const clearSaved = () => setSaved(false)

  return (
    <Card title={S.settings.dhis2Config} description={S.settings.dhis2ConfigHint}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label={S.settings.dhis2OrgUnit}
          value={orgUnit}
          onChange={(v) => {
            setOrgUnit(v)
            clearSaved()
          }}
        />
        <Field
          label={S.settings.dhis2DataSet}
          value={dataSet}
          onChange={(v) => {
            setDataSet(v)
            clearSaved()
          }}
        />
      </div>
      <label className="mt-4 flex flex-col gap-2">
        <span className="text-sm font-medium text-ink">{S.settings.dhis2ElementMap}</span>
        <span className="text-sm text-muted">{S.settings.dhis2ElementMapHint}</span>
        {/* The look of a Field: a filled well with an edge along its foot. */}
        <textarea
          value={elementMapText}
          onChange={(e) => {
            setElementMapText(e.target.value)
            setInvalidMap(false)
            clearSaved()
          }}
          rows={5}
          spellCheck={false}
          aria-invalid={invalidMap || undefined}
          className={`w-full rounded-t-md border-0 border-b bg-fill px-3 py-2 font-mono text-sm text-ink transition-colors hover:bg-fill-strong ${invalidMap ? 'border-alert' : 'border-edge'}`}
        />
      </label>
      {invalidMap ? (
        <p className="mt-2 flex items-start gap-1 text-sm text-alert" role="alert">
          <span className="flex h-5 shrink-0 items-center">
            <AlertTriangle size={16} aria-hidden />
          </span>
          {S.settings.dhis2ElementMapInvalid}
        </p>
      ) : null}
      <SaveRow onSave={() => void save()} busy={busy} saved={saved} />
    </Card>
  )
}
