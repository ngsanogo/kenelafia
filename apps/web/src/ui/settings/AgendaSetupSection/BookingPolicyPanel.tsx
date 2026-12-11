import { useState } from 'react'
import {
  ACCEPTED_PAYMENT_METHODS,
  BOOKING_CUTOFF_MAX_HOURS,
  DEFAULT_BOOKING_POLICY,
  type AcceptedPaymentMethod,
  type BookingPolicy,
} from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import { S, getActiveLocale } from '@/i18n'
import { languageNameIn } from '@kenelafia/i18n/languageNames'
import { updateSiteSettings } from '@/repo/siteSettings'
import { Alert, NativeSelect } from '@/ui/common/primitives'
import { userFacingError } from '@/ui/common/errorMessage'
import { SaveRow } from '../SaveRow'

// ── Online booking rules ────────────────────────────────────────────────────────────────────────

const LEAD_CHOICES = [0, 15, 30, 60, 120, 240, 1440, 2880]
const HORIZON_CHOICES = [7, 14, 30, 60, 90, 180]
const CUTOFF_CHOICES = [0, 1, 2, 4, 12, 24, 48, BOOKING_CUTOFF_MAX_HOURS]
/** Booking language codes; labels come from the active UI locale via `languageNameIn`. */
const LANGUAGE_CHOICES = ['fr', 'en', 'ar', 'bm', 'wo', 'ff', 'ha', 'dyu', 'mos', 'sw', 'yo', 'pt']

function paymentLabel(method: AcceptedPaymentMethod): string {
  if (method === 'cash') return S.agendaSetup.paymentCash
  if (method === 'mobile-money') return S.agendaSetup.paymentMobileMoney
  if (method === 'insurance') return S.agendaSetup.paymentInsurance
  return S.agendaSetup.paymentCard
}

function languageName(code: string): string {
  return languageNameIn(getActiveLocale(), code)
}

export function BookingPolicyPanel({
  rt,
  session,
  site,
  onSiteUpdated,
}: {
  rt: AppRuntime
  session: Session
  site: SiteSingleton
  onSiteUpdated: (site: SiteSingleton) => void
}) {
  const [policy, setPolicy] = useState<BookingPolicy>(site.booking ?? DEFAULT_BOOKING_POLICY)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function patch(next: Partial<BookingPolicy>) {
    setPolicy((current) => ({ ...current, ...next }))
    setSaved(false)
  }

  function toggle<T extends string>(list: readonly T[], value: T, on: boolean): T[] {
    return on ? [...list.filter((v) => v !== value), value] : list.filter((v) => v !== value)
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      const updated = await updateSiteSettings(rt.db, { booking: policy }, session.user.role)
      onSiteUpdated(updated)
      setSaved(true)
    } catch (err) {
      setError(userFacingError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="flex flex-col gap-4" aria-labelledby="agenda-policy-title">
      <h3 id="agenda-policy-title" className="text-base font-semibold text-ink">
        {S.agendaSetup.policyTitle}
      </h3>
      <p className="text-muted">{S.agendaSetup.policyIntro}</p>
      <label className="flex items-center gap-2 text-ink">
        <input
          type="checkbox"
          className="h-4 w-4 accent-ink"
          checked={policy.enabled}
          onChange={(e) => patch({ enabled: e.target.checked })}
        />
        {S.agendaSetup.policyEnabled}
      </label>
      <div className="grid gap-4 sm:grid-cols-3">
        <NativeSelect
          label={S.agendaSetup.minLead}
          value={String(policy.minLeadMinutes)}
          onChange={(e) => patch({ minLeadMinutes: Number(e.target.value) })}
        >
          {LEAD_CHOICES.map((m) => (
            <option key={m} value={m}>
              {m === 0 ? S.agendaSetup.leadNone : S.agendaSetup.leadMinutes(m)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          label={S.agendaSetup.horizon}
          value={String(policy.horizonDays)}
          onChange={(e) => patch({ horizonDays: Number(e.target.value) })}
        >
          {HORIZON_CHOICES.map((d) => (
            <option key={d} value={d}>
              {S.agendaSetup.horizonDays(d)}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          label={S.agendaSetup.cutoff}
          value={String(policy.cancelCutoffHours)}
          onChange={(e) => patch({ cancelCutoffHours: Number(e.target.value) })}
        >
          {CUTOFF_CHOICES.map((h) => (
            <option key={h} value={h}>
              {S.agendaSetup.cutoffHours(h)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-ink">{S.agendaSetup.paymentMethods}</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {ACCEPTED_PAYMENT_METHODS.map((method) => (
            <label key={method} className="flex items-center gap-2 text-ink">
              <input
                type="checkbox"
                className="h-4 w-4 accent-ink"
                checked={policy.paymentMethods.includes(method)}
                onChange={(e) =>
                  patch({ paymentMethods: toggle(policy.paymentMethods, method, e.target.checked) })
                }
              />
              {paymentLabel(method)}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium text-ink">{S.agendaSetup.languages}</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {LANGUAGE_CHOICES.map((code) => (
            <label key={code} className="flex items-center gap-2 text-ink">
              <input
                type="checkbox"
                className="h-4 w-4 accent-ink"
                checked={policy.languages.includes(code)}
                onChange={(e) => patch({ languages: toggle(policy.languages, code, e.target.checked) })}
              />
              {languageName(code)}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="flex flex-col gap-2">
        <span className="text-sm font-medium text-ink">{S.agendaSetup.accessInfo}</span>
        <span className="text-sm text-muted">{S.agendaSetup.accessInfoHint}</span>
        <textarea
          value={policy.accessInfo ?? ''}
          onChange={(e) => patch({ accessInfo: e.target.value })}
          rows={2}
          maxLength={1000}
          className="rounded-md border-b border-edge bg-fill px-3 py-2 text-base text-ink"
        />
      </label>
      <label className="flex flex-col gap-2">
        <span className="text-sm font-medium text-ink">{S.agendaSetup.facilityPresentation}</span>
        <textarea
          value={policy.presentation ?? ''}
          onChange={(e) => patch({ presentation: e.target.value })}
          rows={3}
          maxLength={1000}
          className="rounded-md border-b border-edge bg-fill px-3 py-2 text-base text-ink"
        />
      </label>
      <label className="flex items-center gap-2 text-ink">
        <input
          type="checkbox"
          className="h-4 w-4 accent-ink"
          checked={policy.directoryListed}
          onChange={(e) => patch({ directoryListed: e.target.checked })}
        />
        {S.agendaSetup.directoryListed}
      </label>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <SaveRow onSave={() => void save()} busy={busy} saved={saved} />
    </section>
  )
}
