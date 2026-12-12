import { Fragment, type Dispatch, type SetStateAction } from 'react'
import {
  BadgeCheck,
  CircleCheck,
  CircleDashed,
  Clock,
  KeyRound,
  PauseCircle,
  Pencil,
  PlayCircle,
  Printer,
  ShieldOff,
  Trash2,
} from 'lucide-react'
import type { PlatformPlan, SiteSummary } from '@kenelafia/api-contract'
import { subscriptionState } from '@kenelafia/api-contract'
import { Button, IconButton, TD_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import {
  moduleLabel,
  subscriptionNeedsAttention,
  subscriptionStateLabel,
} from '@/ui/platform/contractLabels'
import { SiteContractPanel } from '@/ui/platform/SiteContractPanel'
import { SiteRenameForm } from '@/ui/platform/SiteRenameForm'
import { PlatformMfaReset } from '../PlatformMfaReset'
import { PlatformVerificationDocs } from '../PlatformVerificationDocs'
import { SiteEntitlementsEditor } from './siteEntitlements'
import { ConfirmPair, DisclosureMark, StatusMark } from './sitesTableMarks'
import type { RowPanel } from './types'

export function SiteRow({
  site,
  plans,
  today,
  planName,
  panel,
  toggle,
  setOpen,
  confirmDelete,
  setConfirmDelete,
  confirmSuspend,
  setConfirmSuspend,
  confirmRegen,
  setConfirmRegen,
  onWelcomePrint,
  onLogout,
  refresh,
  setError,
  onVerify,
  onRegenerate,
  onToggleSuspend,
  onDelete,
}: {
  site: SiteSummary
  plans: PlatformPlan[]
  today: string
  planName: (id: string | null) => string
  panel: RowPanel | null
  toggle: (siteId: string, panel: RowPanel) => void
  setOpen: Dispatch<SetStateAction<{ siteId: string; panel: RowPanel } | null>>
  confirmDelete: string | null
  setConfirmDelete: Dispatch<SetStateAction<string | null>>
  confirmSuspend: string | null
  setConfirmSuspend: Dispatch<SetStateAction<string | null>>
  confirmRegen: string | null
  setConfirmRegen: Dispatch<SetStateAction<string | null>>
  onWelcomePrint: (site: SiteSummary) => void
  onLogout: () => void
  refresh: () => Promise<void>
  setError: Dispatch<SetStateAction<string | null>>
  onVerify: (site: SiteSummary) => Promise<void>
  onRegenerate: (site: SiteSummary) => Promise<void>
  onToggleSuspend: (site: SiteSummary) => Promise<void>
  onDelete: (siteId: string) => Promise<void>
}) {
  const state = subscriptionState(site.subscription, today)
  return (
    <Fragment>
      <tr className={`${TR_CLASS} ${panel ? 'bg-fill-strong' : ''}`}>
        <td className={`${TD_CLASS} min-w-56`}>
          <p className="font-medium break-words">{site.name}</p>
          <p className="text-xs text-muted">
            {site.codePrefix} · <span className="font-mono break-all">{site.siteId}</span>
          </p>
          {site.city ? <p className="text-xs text-muted">{site.city}</p> : null}
        </td>
        {/* One column for where the facility stands: spread over three, they pushed the actions off screen. */}
        <td className={TD_CLASS}>
          <div className="flex flex-col items-start gap-1">
            {site.status === 'active' ? (
              <StatusMark icon={<CircleCheck size={16} className="text-ok" />}>
                {S.platform.console.statusActive}
              </StatusMark>
            ) : (
              <StatusMark icon={<PauseCircle size={16} className="text-warn" />}>
                {S.platform.console.statusSuspended}
              </StatusMark>
            )}
            {site.verified ? (
              <StatusMark icon={<BadgeCheck size={16} className="text-ok" />}>
                {S.platform.console.statusVerified}
              </StatusMark>
            ) : (
              <StatusMark icon={<CircleDashed size={16} className="text-muted" />}>
                {S.platform.console.statusUnverified}
              </StatusMark>
            )}
            <span className="block text-xs text-muted tabular-nums">
              {site.verificationDocumentsReady > 0
                ? fmt(S.platform.console.documentsReady, {
                    count: String(site.verificationDocumentsReady),
                  })
                : S.platform.console.documentsNone}
            </span>
          </div>
          {/* Quiet: a filled well disappears into a hovered/opened row. */}
          {site.verified ? null : (
            <Button
              variant="quiet"
              className="-ml-4 whitespace-nowrap"
              onPress={() => void onVerify(site)}
            >
              <BadgeCheck size={16} aria-hidden />
              {S.platform.console.verify}
            </Button>
          )}
          <Button
            variant="quiet"
            className="-ml-4 whitespace-nowrap"
            aria-expanded={panel === 'docs'}
            onPress={() => toggle(site.siteId, 'docs')}
          >
            {S.platform.console.documentsReview}
            <DisclosureMark open={panel === 'docs'} />
          </Button>
        </td>
        <td className={`${TD_CLASS} min-w-44`}>
          <span className="block">{planName(site.subscription.planId)}</span>
          <span
            className={`block text-xs ${subscriptionNeedsAttention(state) ? 'font-medium text-alert' : 'text-muted'}`}
          >
            {subscriptionStateLabel(state)}
          </span>
          <Button
            variant="quiet"
            className="-ml-4 whitespace-nowrap"
            aria-expanded={panel === 'contract'}
            onPress={() => toggle(site.siteId, 'contract')}
          >
            {S.platform.sites.contractManage}
            <DisclosureMark open={panel === 'contract'} />
          </Button>
        </td>
        <td className={TD_CLASS}>
          <div className="flex items-center gap-1">
            {site.bootstrapActivated ? (
              <StatusMark icon={<CircleCheck size={16} className="text-ok" />}>
                {S.platform.console.adminActivated}
              </StatusMark>
            ) : (
              <StatusMark icon={<Clock size={16} className="text-warn" />}>
                {S.platform.console.adminPending}
              </StatusMark>
            )}
            <IconButton
              className="-my-2"
              label={fmt(S.platform.console.mfaResetAria, { name: site.name })}
              aria-expanded={panel === 'mfa'}
              onPress={() => toggle(site.siteId, 'mfa')}
            >
              <ShieldOff size={16} aria-hidden />
            </IconButton>
          </div>
        </td>
        <td className={`${TD_CLASS} text-right tabular-nums`}>{site.deviceCount}</td>
        <td className={TD_CLASS}>
          <span className="block">
            {site.entitlements.length === 0
              ? S.platform.console.entitlementsNone
              : site.entitlements.map(moduleLabel).join(', ')}
          </span>
          <Button
            variant="quiet"
            className="-ml-4 whitespace-nowrap"
            aria-expanded={panel === 'entitlements'}
            onPress={() => toggle(site.siteId, 'entitlements')}
          >
            {S.platform.console.entitlementsEdit}
            <DisclosureMark open={panel === 'entitlements'} />
          </Button>
        </td>
        <td className={`${TD_CLASS} min-w-48`}>
          <div className="flex flex-wrap items-start justify-end gap-1">
            <IconButton
              label={fmt(S.platform.sites.welcomeAria, { name: site.name })}
              onPress={() => onWelcomePrint(site)}
            >
              <Printer size={16} aria-hidden />
            </IconButton>
            <IconButton
              label={fmt(S.platform.sites.renameAria, { name: site.name })}
              aria-expanded={panel === 'rename'}
              onPress={() => toggle(site.siteId, 'rename')}
            >
              <Pencil size={16} aria-hidden />
            </IconButton>
            {confirmRegen === site.siteId ? (
              // Regenerating voids the old key — two-click confirm.
              <ConfirmPair onCancel={() => setConfirmRegen(null)}>
                <Button onPress={() => void onRegenerate(site)}>
                  {S.platform.console.regenerateConfirm}
                </Button>
              </ConfirmPair>
            ) : (
              <IconButton
                label={S.platform.console.regenerateAria}
                onPress={() => setConfirmRegen(site.siteId)}
              >
                <KeyRound size={16} aria-hidden />
              </IconButton>
            )}
            {site.status === 'active' && confirmSuspend === site.siteId ? (
              // Suspend drops login/sync for every workstation — two-click;
              // reactivate stays one click.
              <ConfirmPair onCancel={() => setConfirmSuspend(null)}>
                <Button variant="danger" onPress={() => void onToggleSuspend(site)}>
                  {S.platform.console.suspendConfirm}
                </Button>
              </ConfirmPair>
            ) : (
              <IconButton
                label={
                  site.status === 'active'
                    ? S.platform.console.suspendAria
                    : S.platform.console.activateAria
                }
                onPress={() => {
                  if (site.status === 'active') setConfirmSuspend(site.siteId)
                  else void onToggleSuspend(site)
                }}
              >
                {site.status === 'active' ? (
                  <PauseCircle size={16} aria-hidden />
                ) : (
                  <PlayCircle size={16} aria-hidden />
                )}
              </IconButton>
            )}
            {confirmDelete === site.siteId ? (
              <ConfirmPair onCancel={() => setConfirmDelete(null)}>
                <Button variant="danger" onPress={() => void onDelete(site.siteId)}>
                  {S.platform.console.deleteConfirm}
                </Button>
              </ConfirmPair>
            ) : (
              <IconButton
                label={fmt(S.platform.console.deleteAria, { name: site.name })}
                onPress={() => setConfirmDelete(site.siteId)}
              >
                <Trash2 size={16} aria-hidden />
              </IconButton>
            )}
          </div>
        </td>
      </tr>
      {panel ? (
        // Panel under the row, bordered so it does not look like the next site. It stays in view when
        // a narrow screen has the table scrolled to the action that opened it.
        <tr>
          <td colSpan={7} className="border-b border-line px-3 pt-4 pb-8">
            <div className="sticky left-3 flex max-w-3xl flex-col gap-8">
              {panel === 'docs' ? (
                <PlatformVerificationDocs
                  siteId={site.siteId}
                  verified={site.verified}
                  onChanged={() => void refresh()}
                  onSessionExpired={onLogout}
                />
              ) : null}
              {panel === 'contract' ? (
                <SiteContractPanel site={site} plans={plans} onChanged={refresh} />
              ) : null}
              {panel === 'rename' ? (
                <SiteRenameForm
                  site={site}
                  onRenamed={async () => {
                    setOpen(null)
                    await refresh()
                  }}
                />
              ) : null}
              {panel === 'entitlements' ? (
                <SiteEntitlementsEditor
                  site={site}
                  onSaved={async () => {
                    setOpen(null)
                    await refresh()
                  }}
                  onError={() => setError(S.platform.console.actionError)}
                />
              ) : null}
              {panel === 'mfa' ? <PlatformMfaReset site={site} onClose={() => setOpen(null)} /> : null}
            </div>
          </td>
        </tr>
      ) : null}
    </Fragment>
  )
}
