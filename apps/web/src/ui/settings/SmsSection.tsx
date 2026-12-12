import { useCallback, useState } from 'react'
import { AlertTriangle, Smartphone } from 'lucide-react'
import {
  REMINDER_LEADS,
  renderSms,
  smsLength,
  toGsm7,
  type DemoPhoneMessage,
  type ReminderLead,
  type SmsJournalEntry,
  type SmsOverview,
  type SmsSettings,
} from '@kenelafia/api-contract'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import type { AppRuntime } from '@/app/runtime'
import { sessionCan, type Session } from '@/auth/session'
import { S, getIntlLocaleTag } from '@/i18n'
import { updateSiteSettings } from '@/repo/siteSettings'
import { createSyncFetch, readProblem } from '@/sync/config'
import { Alert, Button, Card, Field, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { userFacingError } from '@/ui/common/errorMessage'
import { SaveRow } from './SaveRow'

/** Below this many messages left, the panel warns that reminders will soon stop. */
const LOW_CREDIT = 20

function defaultSettings(): SmsSettings {
  return {
    enabled: false,
    leadHours: [24],
    confirmation: S.sms.defaultConfirmation,
    reminder: S.sms.defaultReminder,
    offer: S.sms.defaultOffer,
    recall: S.sms.defaultRecall,
  }
}

/** A message rendered with sample values, to show its length before it is saved. */
function sample(template: string): string {
  return toGsm7(
    renderSms(template, {
      site: S.sms.sampleSite,
      date: '13/10',
      time: '09:00',
      clinician: S.sms.sampleClinician,
      code: 'ABCD2345',
      link: 'https://example.org/r/AbCdEfGhIjKlMnOpQrStUv',
    }),
  )
}

async function loadOverview(
  siteId: string,
): Promise<{ overview: SmsOverview; phone: DemoPhoneMessage[] }> {
  const fetchFn = createSyncFetch({ siteId })
  const res = await fetchFn('/api/v1/facility/sms')
  if (!res.ok) throw new Error((await readProblem(res)).code)
  const overview = (await res.json()) as SmsOverview
  let phone: DemoPhoneMessage[] = []
  if (overview.driver === 'log') {
    const demo = await fetchFn('/api/v1/facility/sms/demo-phone')
    if (demo.ok) phone = ((await demo.json()) as { messages: DemoPhoneMessage[] }).messages
  }
  return { overview, phone }
}

function statusLabel(entry: SmsJournalEntry): string {
  if (entry.status === 'suppressed' || entry.status === 'cancelled') {
    return entry.reason ? S.sms.reason[entry.reason] : S.sms.status[entry.status]
  }
  return S.sms.status[entry.status]
}

function when(iso: string): string {
  return new Intl.DateTimeFormat(getIntlLocaleTag(), { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(iso),
  )
}

/** A message's text with its link made clickable, for the demo phone. */
function withLinks(text: string) {
  return text.split(/(https?:\/\/\S+)/).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
      >
        {part}
      </a>
    ) : (
      part
    ),
  )
}

/** Confirmation / reminder SMS settings, credit, and (on demo) an on-screen phone. */
export function SmsSection({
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
  const canEdit = sessionCan(session, 'settings:write')
  const load = useCallback(() => loadOverview(site.siteId), [site.siteId])
  const { data, loadError, reload } = useLoadable(load, { fallbackMessage: S.sms.loadError })
  // Missing offer/recall fields get defaults so they can be edited.
  const [settings, setSettings] = useState<SmsSettings>(
    site.sms
      ? { offer: S.sms.defaultOffer, recall: S.sms.defaultRecall, ...site.sms }
      : defaultSettings(),
  )
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [testPhone, setTestPhone] = useState('')
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)

  const patch = (next: Partial<SmsSettings>) => {
    setSettings((s) => ({ ...s, ...next }))
    setSaved(false)
  }

  async function save() {
    setBusy(true)
    setError(null)
    try {
      // Empty offer/recall means the facility does not send that kind (omit the field).
      const { offer, recall, ...always } = settings
      const sms: SmsSettings = {
        ...always,
        ...(offer?.trim() ? { offer } : {}),
        ...(recall?.trim() ? { recall } : {}),
      }
      const updated = await updateSiteSettings(rt.db, { sms }, session.user.role)
      onSiteUpdated(updated)
      setSaved(true)
    } catch (err) {
      setError(userFacingError(err))
    } finally {
      setBusy(false)
    }
  }

  async function sendTest() {
    setTestResult(null)
    const res = await createSyncFetch({ siteId: site.siteId })('/api/v1/facility/sms/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: testPhone }),
    }).catch(() => null)
    if (res?.ok) {
      setTestResult({ ok: true, text: S.sms.testSent })
      await reload()
      return
    }
    const code = res ? (await readProblem(res)).code : 'offline'
    setTestResult({
      ok: false,
      text:
        code === 'sms.no_credit'
          ? S.sms.reason.no_credit
          : code === 'booking.not_configured'
            ? S.sms.testNeedsSave
            : S.sms.testFailed,
    })
  }

  if (loadError) {
    return (
      <Card title={S.sms.title}>
        <LoadErrorCard message={loadError} onRetry={() => void reload()} />
      </Card>
    )
  }
  const overview = data?.overview

  return (
    <Card title={S.sms.title} description={S.sms.intro} bodyClassName="flex flex-col gap-8">
      {overview?.driver === 'none' ? <Alert tone="info">{S.sms.noGateway}</Alert> : null}
      {overview && overview.driver !== 'none' ? (
        <p className="text-ink">
          {S.sms.balance(overview.balance)}
          {settings.enabled && overview.balance < LOW_CREDIT ? (
            <span className="ml-2 inline-flex items-center gap-1 text-warn">
              <AlertTriangle size={16} aria-hidden /> {S.sms.lowCredit}
            </span>
          ) : null}
        </p>
      ) : null}

      <section className="flex flex-col gap-4" aria-labelledby="sms-settings-title">
        <h3 id="sms-settings-title" className="text-base font-semibold text-ink">
          {S.sms.settingsTitle}
        </h3>
        <label className="flex items-center gap-2 text-ink">
          <input
            type="checkbox"
            className="h-4 w-4 accent-ink"
            checked={settings.enabled}
            disabled={!canEdit}
            onChange={(e) => patch({ enabled: e.target.checked })}
          />
          {S.sms.enabled}
        </label>
        <fieldset className="flex flex-col gap-2" disabled={!canEdit}>
          <legend className="text-sm font-medium text-ink">{S.sms.leads}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {[...REMINDER_LEADS].reverse().map((lead) => (
              <label key={lead} className="flex items-center gap-2 text-ink">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-ink"
                  checked={settings.leadHours.includes(lead)}
                  onChange={(e) =>
                    patch({
                      leadHours: e.target.checked
                        ? [...settings.leadHours, lead]
                        : settings.leadHours.filter((h): h is ReminderLead => h !== lead),
                    })
                  }
                />
                {S.sms.leadHours(lead)}
              </label>
            ))}
          </div>
        </fieldset>
        {(['confirmation', 'reminder', 'offer', 'recall'] as const).map((kind) => {
          const template = settings[kind] ?? ''
          const text = sample(template)
          const length = smsLength(text)
          const label =
            kind === 'confirmation'
              ? S.sms.confirmationText
              : kind === 'reminder'
                ? S.sms.reminderText
                : kind === 'offer'
                  ? S.sms.offerText
                  : S.sms.recallText
          const hint =
            kind === 'offer' ? S.sms.offerHint : kind === 'recall' ? S.sms.recallHint : undefined
          return (
            <label key={kind} className="flex flex-col gap-2">
              <span className="text-sm font-medium text-ink">{label}</span>
              {hint ? <span className="text-sm text-muted">{hint}</span> : null}
              <textarea
                value={template}
                disabled={!canEdit}
                onChange={(e) => patch({ [kind]: e.target.value })}
                rows={3}
                maxLength={320}
                className="rounded-md border-b border-edge bg-fill px-3 py-2 text-base text-ink"
              />
              <span className="text-sm text-muted">
                {S.sms.preview(text)} · {S.sms.segments(length.segments)}
              </span>
            </label>
          )
        })}
        <p className="text-sm text-muted">{S.sms.placeholders}</p>
        {error ? <Alert tone="error">{error}</Alert> : null}
        {canEdit ? <SaveRow onSave={() => void save()} busy={busy} saved={saved} /> : null}
      </section>

      {canEdit && overview && overview.driver !== 'none' ? (
        <section className="flex flex-col gap-3" aria-labelledby="sms-test-title">
          <h3 id="sms-test-title" className="text-base font-semibold text-ink">
            {S.sms.testTitle}
          </h3>
          <div className="flex flex-wrap items-end gap-3">
            <Field
              label={S.sms.testPhone}
              value={testPhone}
              onChange={setTestPhone}
              type="tel"
              inputMode="tel"
            />
            <Button onPress={() => void sendTest()} isDisabled={testPhone.trim().length < 6}>
              {S.sms.testSend}
            </Button>
          </div>
          {testResult ? (
            <Alert tone={testResult.ok ? 'success' : 'error'}>{testResult.text}</Alert>
          ) : null}
        </section>
      ) : null}

      {data && data.phone.length > 0 ? (
        <section className="flex flex-col gap-3" aria-labelledby="sms-demo-title">
          <h3 id="sms-demo-title" className="flex items-center gap-2 text-base font-semibold text-ink">
            <Smartphone size={18} aria-hidden /> {S.sms.demoPhoneTitle}
          </h3>
          <p className="text-sm text-muted">{S.sms.demoPhoneHint}</p>
          <ul className="flex max-w-md flex-col gap-2">
            {data.phone.map((message) => (
              <li key={message.id} className="rounded-md bg-fill px-3 py-2">
                <p className="text-xs text-muted">
                  {message.to} · {when(message.sentAt)}
                </p>
                <p className="break-words text-ink">{withLinks(message.text)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {overview && overview.journal.length > 0 ? (
        <section className="flex flex-col gap-3" aria-labelledby="sms-journal-title">
          <h3 id="sms-journal-title" className="text-base font-semibold text-ink">
            {S.sms.journalTitle}
          </h3>
          <Table caption={S.sms.journalTitle} captionHidden>
            <thead>
              <tr>
                <th scope="col" className={TH_CLASS}>
                  {S.sms.journalWhen}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.sms.journalKind}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.sms.journalTo}
                </th>
                <th scope="col" className={TH_CLASS}>
                  {S.sms.journalStatus}
                </th>
              </tr>
            </thead>
            <tbody>
              {overview.journal.map((entry) => (
                <tr key={entry.id} className={TR_CLASS}>
                  <td className={TD_CLASS}>{when(entry.plannedFor)}</td>
                  <td className={TD_CLASS}>{S.sms.kind[entry.kind]}</td>
                  <td className={TD_CLASS}>{entry.to}</td>
                  <td className={TD_CLASS}>{statusLabel(entry)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      ) : null}
    </Card>
  )
}
