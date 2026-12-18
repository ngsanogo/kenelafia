import { useEffect, useState } from 'react'
import { Check, Copy, KeyRound, RefreshCw } from 'lucide-react'
import {
  Alert,
  Button,
  Card,
  Field,
  NativePasswordInput,
  Table,
  TD_CLASS,
  TR_CLASS,
} from '@/ui/common/primitives'
import { INACTIVE_ACCOUNT_DAYS_MAX } from '@kenelafia/api-contract'
import { RecoveryKeyReveal } from '../account/RecoveryKeyReveal'
import { useConfirm } from '../common/ConfirmDialog'
import { S } from '@/i18n'
import { formatRecordedDate } from '@/ui/agenda/agendaFormat'
import { parseTypedNumber } from '@/ui/common/typedNumber'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { sessionCan } from '@/auth/session'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { siteSecurity } from '@/auth/enrollment'
import {
  parseSiteSecuritySettings,
  type FacilitySecurityPatch,
  type SiteSecuritySettings,
} from '@kenelafia/api-contract'
import { regenerateRecoveryKey } from '@/auth/vault'
import { updateSiteSettings } from '@/repo/siteSettings'
import {
  patchFacilitySecurity,
  regenerateInstallationKey,
  listFacilityDevices,
  revokeFacilityDevice,
} from '@/api/facility'
import { loadSyncToken } from '@/sync/config'

export function SecurityPanel({
  rt,
  site,
  session,
  onSiteUpdated,
}: {
  rt: AppRuntime
  site: SiteSingleton
  session: Session
  onSiteUpdated: (site: SiteSingleton) => void
}) {
  const canManage = sessionCan(session, 'settings:write')
  const confirm = useConfirm()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newInstallKey, setNewInstallKey] = useState<string | null>(null)
  const [newRecoveryKey, setNewRecoveryKey] = useState<string | null>(null)
  const [recoveryPassword, setRecoveryPassword] = useState('')
  const [copied, setCopied] = useState(false)
  const [devices, setDevices] = useState<
    { deviceId: string; label: string | null; enrolledAt: string; lastSyncAt: string | null }[] | null
  >(null)

  // One source of the default: the facility's rules, or the ones a new facility starts with.
  const rules = siteSecurity(site)
  const recoveryOn = rules.recoveryKeyEnabled

  /**
   * Sends one rule to the server and returns the rules to keep here: the server's answer when it
   * gave one — it holds the truth, and this workstation's copy may be stale — or, offline,
   * the local change.
   */
  async function saveRules(
    patch: FacilitySecurityPatch,
    offline: SiteSecuritySettings,
  ): Promise<SiteSecuritySettings> {
    if (!loadSyncToken(site.siteId)) return offline
    const answer = await patchFacilitySecurity(site.siteId, patch)
    return parseSiteSecuritySettings(answer.security)
  }

  async function toggleRecovery(enabled: boolean) {
    if (!canManage) return
    setBusy(true)
    setError(null)
    try {
      const security = await saveRules(
        { recoveryKeyEnabled: enabled },
        { ...rules, recoveryKeyEnabled: enabled },
      )
      const updated = await updateSiteSettings(rt.db, { security }, session.user.role)
      onSiteUpdated(updated)
    } catch {
      setError(S.security.saveError)
    } finally {
      setBusy(false)
    }
  }

  async function toggleMfa(enabled: boolean) {
    if (!canManage) return
    setBusy(true)
    setError(null)
    try {
      const security = await saveRules(
        { mfaNewDeviceEnabled: enabled },
        {
          ...rules,
          mfaNewDeviceEnabled: enabled,
          // Turning the check off while a mandate stands is refused by the server; the local
          // copy mirrors the same rule instead of showing a state the server will not hold.
          mfaMandatory: enabled ? rules.mfaMandatory : false,
        },
      )
      const updated = await updateSiteSettings(rt.db, { security }, session.user.role)
      onSiteUpdated(updated)
    } catch {
      setError(S.security.saveError)
    } finally {
      setBusy(false)
    }
  }

  async function toggleMfaMandatory(mandatory: boolean) {
    if (!canManage) return
    setBusy(true)
    setError(null)
    try {
      const security = await saveRules(
        { mfaMandatory: mandatory },
        {
          ...rules,
          mfaNewDeviceEnabled: mandatory ? true : rules.mfaNewDeviceEnabled,
          mfaMandatory: mandatory,
        },
      )
      const updated = await updateSiteSettings(rt.db, { security }, session.user.role)
      onSiteUpdated(updated)
    } catch {
      setError(S.security.saveError)
    } finally {
      setBusy(false)
    }
  }

  async function saveIdleDays(raw: string) {
    if (!canManage) return
    // `1.000` on a French screen is a thousand days: read as 1, it would close every account a day
    // after its last sign-in.
    const days = raw.trim() === '' ? 0 : parseTypedNumber(raw)
    if (days === undefined || days < 0 || days > INACTIVE_ACCOUNT_DAYS_MAX) {
      setError(S.security.idleDaysInvalid)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const security = await saveRules(
        { inactiveAccountDays: days },
        { ...rules, inactiveAccountDays: days },
      )
      const updated = await updateSiteSettings(rt.db, { security }, session.user.role)
      onSiteUpdated(updated)
    } catch {
      setError(S.security.saveError)
    } finally {
      setBusy(false)
    }
  }

  async function handleRegenerateInstallKey() {
    if (!canManage || !loadSyncToken(site.siteId)) {
      setError(S.security.serverRequired)
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await regenerateInstallationKey(site.siteId)
      setNewInstallKey(res.installationKey)
    } catch {
      setError(S.security.regenerateError)
    } finally {
      setBusy(false)
    }
  }

  async function handleGenerateRecoveryKey() {
    if (!recoveryPassword) return
    setBusy(true)
    setError(null)
    try {
      const key = await regenerateRecoveryKey(rt, session.user.id, recoveryPassword)
      if (!key) {
        setError(S.security.recoveryPasswordWrong)
        return
      }
      setNewRecoveryKey(key)
      setRecoveryPassword('')
    } catch {
      setError(S.security.regenerateError)
    } finally {
      setBusy(false)
    }
  }

  async function loadDevices() {
    if (!loadSyncToken(site.siteId)) return
    try {
      const res = await listFacilityDevices(site.siteId)
      setDevices(res.devices)
    } catch {
      setDevices([])
    }
  }

  async function revokeDevice(deviceId: string) {
    if (!loadSyncToken(site.siteId)) return
    // Revoking erases what that workstation holds at its next connection, including what it
    // had not sent yet: the person pressing must know it before, not after.
    const ok = await confirm({
      title: S.security.revokeDeviceConfirmTitle,
      message: S.security.revokeDeviceConfirm,
      confirmLabel: S.security.revokeDevice,
      danger: true,
    })
    if (!ok) return
    setBusy(true)
    try {
      await revokeFacilityDevice(site.siteId, deviceId)
      await loadDevices()
    } catch {
      setError(S.security.regenerateError)
    } finally {
      setBusy(false)
    }
  }

  function copyKey(text: string) {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    })
  }

  if (!canManage) return null

  return (
    <Card title={S.security.title} description={S.security.subtitle}>
      <div className="flex flex-col gap-8">
        {error ? (
          <Alert tone="error" role="alert">
            {error}
          </Alert>
        ) : null}

        <div className="flex flex-col gap-4">
          <SecurityToggle
            label={S.security.recoveryToggle}
            description={S.security.recoveryToggleDesc}
            checked={recoveryOn}
            disabled={busy}
            onChange={(checked) => void toggleRecovery(checked)}
          />
          <SecurityToggle
            label={S.security.mfaToggle}
            description={S.security.mfaToggleDesc}
            checked={rules.mfaNewDeviceEnabled}
            disabled={busy}
            onChange={(checked) => void toggleMfa(checked)}
          />
          <SecurityToggle
            label={S.security.mfaMandatoryToggle}
            description={S.security.mfaMandatoryToggleDesc}
            checked={rules.mfaMandatory}
            disabled={busy}
            onChange={(checked) => void toggleMfaMandatory(checked)}
          />
        </div>

        <section className="flex flex-col gap-2 sm:max-w-md">
          <h3 className="text-sm font-semibold text-ink">{S.security.idleTitle}</h3>
          <p className="text-sm text-muted">{S.security.idleDesc}</p>
          <IdleDaysField
            value={rules.inactiveAccountDays}
            disabled={busy}
            onSave={(v) => void saveIdleDays(v)}
          />
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">{S.security.installationKeyTitle}</h3>
          <p className="text-sm text-muted">{S.security.installationKeyDesc}</p>
          <div className="mt-1">
            <Button isDisabled={busy} onPress={() => void handleRegenerateInstallKey()}>
              <RefreshCw size={16} aria-hidden />
              {S.security.regenerateInstallKey}
            </Button>
          </div>
          {newInstallKey ? (
            <Alert tone="warn" role="status" className="mt-2" icon={<KeyRound size={16} aria-hidden />}>
              <p className="font-medium">{S.security.newInstallKeyOnce}</p>
              <code className="mt-2 block font-mono text-sm break-all">{newInstallKey}</code>
              <Button className="mt-3" onPress={() => copyKey(newInstallKey)}>
                {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
                {copied ? S.platform.created.copied : S.security.copyKey}
              </Button>
            </Alert>
          ) : null}
        </section>

        {recoveryOn ? (
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-ink">{S.security.recoveryKeyTitle}</h3>
            <p className="text-sm text-muted">{S.security.recoveryKeyDesc}</p>
            <div className="mt-1 flex flex-col gap-2 sm:max-w-md">
              <NativePasswordInput
                value={recoveryPassword}
                onChange={(e) => setRecoveryPassword(e.target.value)}
                placeholder={S.security.recoveryPasswordPlaceholder}
                aria-label={S.security.recoveryPasswordPlaceholder}
                autoComplete="current-password"
              />
              <div>
                <Button
                  isDisabled={busy || !recoveryPassword}
                  onPress={() => void handleGenerateRecoveryKey()}
                >
                  {S.security.generateRecoveryKey}
                </Button>
              </div>
            </div>
            {newRecoveryKey ? (
              <div className="mt-2">
                <RecoveryKeyReveal recoveryKey={newRecoveryKey} />
              </div>
            ) : null}
          </section>
        ) : null}

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">{S.security.devicesTitle}</h3>
          <div>
            <Button onPress={() => void loadDevices()}>
              <RefreshCw size={16} aria-hidden />
              {S.security.loadDevices}
            </Button>
          </div>
          {devices ? (
            devices.length === 0 ? (
              <p className="text-sm text-muted">{S.security.noDevices}</p>
            ) : (
              <Table caption={S.security.devicesTitle} captionHidden className="mt-2">
                <tbody>
                  {devices.map((d) => (
                    <tr key={d.deviceId} className={TR_CLASS}>
                      <td className={`${TD_CLASS} text-ink`}>
                        {d.label ?? <span className="font-mono">{d.deviceId.slice(0, 8)}</span>}
                      </td>
                      <td className={`${TD_CLASS} text-muted tabular-nums`}>
                        {formatRecordedDate(d.enrolledAt)}
                      </td>
                      <td className={`${TD_CLASS} text-muted`}>
                        {d.lastSyncAt
                          ? `${S.security.deviceLastSync} ${formatRecordedDate(d.lastSyncAt)}`
                          : S.security.deviceNeverSynced}
                      </td>
                      <td className={`${TD_CLASS} text-right`}>
                        {d.deviceId !== rt.device.deviceId ? (
                          <Button variant="quiet" onPress={() => void revokeDevice(d.deviceId)}>
                            {S.security.revokeDevice}
                          </Button>
                        ) : (
                          <span className="font-semibold text-ink">{S.security.thisDevice}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )
          ) : null}
        </section>
      </div>
    </Card>
  )
}

/** One facility-wide security rule: a checkbox, what it does, and what it changes. */
function SecurityToggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="flex items-start gap-3">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-1 size-4 shrink-0 accent-ink"
        aria-label={label}
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{label}</span>
        <span className="mt-1 block text-sm text-muted">{description}</span>
      </span>
    </label>
  )
}

/** Days without use after which an account is refused until reopened, ADR 0004 (`0` = off). */
function IdleDaysField({
  value,
  disabled,
  onSave,
}: {
  value: number
  disabled: boolean
  onSave: (raw: string) => void
}) {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => {
    setDraft(String(value))
  }, [value])
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field
        label={S.security.idleDaysLabel}
        value={draft}
        onChange={setDraft}
        inputMode="numeric"
        autoComplete="off"
        isDisabled={disabled}
      />
      <Button isDisabled={disabled || draft === String(value)} onPress={() => onSave(draft)}>
        {S.common.save}
      </Button>
    </div>
  )
}
