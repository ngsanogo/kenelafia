import type { ComponentType, ReactNode } from 'react'
import {
  CalendarDays,
  ChartColumn,
  ClipboardList,
  ExternalLink,
  FileText,
  FlaskConical,
  Keyboard,
  LifeBuoy,
  LogOut,
  Pill,
  ScanLine,
  Settings,
  Sun,
  Users,
  Wallet,
} from 'lucide-react'
import { S, fmt } from '@/i18n'
import type { Session } from '@/auth/session'
import { roleLabel } from '@/auth/roleLabel'
import type { StorageStatus } from '@/app/persist'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { Badge, IconButton } from '@/ui/common/primitives'
import { ActivePatientChip } from './ActivePatientChip'
import { SyncStatusBadge } from './SyncStatusBadge'
import type { WorkspaceTabId } from './TopBar'

type IconComponent = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>

/** The icon beside each destination: a shape to find it by, never the only way to name it. */
const ICONS: Record<WorkspaceTabId, IconComponent> = {
  home: Sun,
  agenda: CalendarDays,
  patients: Users,
  prescription: ClipboardList,
  reports: FileText,
  imaging: ScanLine,
  billing: Wallet,
  pharmacy: Pill,
  analytics: ChartColumn,
  research: FlaskConical,
  settings: Settings,
  help: LifeBuoy,
  account: Users,
}

/**
 * The destinations in the order a clinic's day uses them, in four groups: the day itself (today,
 * the agenda, the records), care (what a clinician writes), the desk (what is paid and handed out)
 * and management. A group shows only the destinations this person may open, and a group left
 * empty shows no heading.
 */
const NAV_GROUPS: readonly {
  id: 'day' | 'care' | 'desk' | 'manage'
  heading?: (s: typeof S) => string
  items: readonly WorkspaceTabId[]
}[] = [
  { id: 'day', items: ['home', 'agenda', 'patients'] },
  { id: 'care', heading: (s) => s.nav.groupCare, items: ['prescription', 'reports', 'imaging'] },
  { id: 'desk', heading: (s) => s.nav.groupDesk, items: ['billing', 'pharmacy'] },
  { id: 'manage', heading: (s) => s.nav.groupManage, items: ['analytics', 'research', 'settings'] },
]

export interface SideNavEntry {
  id: WorkspaceTabId
  label: string
  badge: number
  onPress: () => void
}

/**
 * The workspace's navigation on a desk-sized screen: a column at the left that is always
 * there, so a person sees at a glance where they are and where everything else is. Below `lg` the
 * top bar and its menu take over (TopBar). The column carries what the bar carried — the facility,
 * the patient kept in context, the sync state, the person and the way out — so on a desk there is
 * no bar at all and the screen starts at the top.
 */
export function SideNav({
  siteName,
  tab,
  entries,
  session,
  sync,
  storage,
  activePatient,
  onOpenActivePatient,
  onDismissActivePatient,
  onGoHelp,
  onGoAccount,
  onLogout,
  onShowShortcuts,
}: {
  siteName: string
  tab: WorkspaceTabId
  /** Every destination this person may open, already filtered (registry ∩ entitlement ∩ RBAC). */
  entries: readonly SideNavEntry[]
  session: Session
  sync: SyncEngineSnapshot
  storage: StorageStatus | null
  activePatient: { id: string; name: string } | null
  onOpenActivePatient: () => void
  onDismissActivePatient: () => void
  onGoHelp: () => void
  onGoAccount: () => void
  onLogout: () => void
  onShowShortcuts: () => void
}) {
  const byId = new Map(entries.map((e) => [e.id, e]))
  return (
    <aside className="sticky top-0 flex h-dvh w-60 shrink-0 flex-col gap-4 border-r border-line bg-page px-3 py-4">
      <div className="flex min-w-0 items-center gap-2 px-2">
        <img src="/favicon.svg" alt="" width={24} height={24} className="size-6 shrink-0" />
        <span className="min-w-0 text-sm leading-tight font-semibold break-words text-ink">
          {siteName}
        </span>
      </div>

      {activePatient ? (
        <div className="px-2">
          <ActivePatientChip
            name={activePatient.name}
            onOpen={onOpenActivePatient}
            onDismiss={onDismissActivePatient}
          />
        </div>
      ) : null}

      <nav
        aria-label={S.topBar.mainNav}
        className="-mx-3 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3"
      >
        {NAV_GROUPS.map((group) => {
          const items = group.items.flatMap((id) => {
            const entry = byId.get(id)
            return entry ? [entry] : []
          })
          if (items.length === 0) return null
          const headingId = `sidenav-${group.id}`
          return (
            <div key={group.id} className="flex flex-col">
              {group.heading ? (
                <p id={headingId} className="px-2 pb-1 text-xs font-medium text-muted">
                  {group.heading(S)}
                </p>
              ) : null}
              <ul
                aria-labelledby={group.heading ? headingId : undefined}
                className="flex flex-col gap-1"
              >
                {items.map((e) => (
                  <li key={e.id}>
                    <NavLink
                      icon={ICONS[e.id]}
                      current={tab === e.id}
                      onPress={e.onPress}
                      badge={e.badge}
                      badgeLabel={badgeLabel(e)}
                    >
                      {e.label}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </nav>

      <div className="flex shrink-0 flex-col gap-1 border-t border-line pt-3">
        <NavLink icon={LifeBuoy} current={tab === 'help'} onPress={onGoHelp}>
          {S.nav.help}
        </NavLink>
        <a
          href="/"
          className="flex min-h-9 items-center gap-3 rounded-md px-2 text-sm text-muted no-underline transition-colors hover:bg-fill hover:text-ink"
        >
          <ExternalLink size={18} aria-hidden />
          {S.nav.publicSite}
        </a>
        <div className="px-2 py-1">
          <SyncStatusBadge sync={sync} storage={storage} />
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onGoAccount}
            aria-current={tab === 'account' ? 'page' : undefined}
            className={`flex min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1 text-left text-sm transition-colors hover:bg-fill ${
              tab === 'account' ? 'bg-fill-strong' : ''
            }`}
          >
            <span className="font-semibold break-words text-ink">{session.user.name}</span>
            <span className="text-xs text-muted">
              {roleLabel(session.user.role)} · {S.nav.account}
            </span>
          </button>
          <IconButton label={S.shortcuts.title} onPress={onShowShortcuts}>
            <Keyboard size={18} aria-hidden />
          </IconButton>
          <IconButton label={S.header.logoutAria} onPress={onLogout}>
            <LogOut size={18} aria-hidden />
          </IconButton>
        </div>
      </div>
    </aside>
  )
}

/** A destination: the current one is ink and semibold on a soft well, as a selected row is. */
function NavLink({
  icon: Icon,
  current,
  onPress,
  badge = 0,
  badgeLabel,
  children,
}: {
  icon: IconComponent
  current: boolean
  onPress: () => void
  badge?: number
  badgeLabel?: string
  children: ReactNode
}) {
  // The count sits over the row, outside the button: the button's visible words are then exactly
  // the start of its name, which says what the count means (WCAG 2.5.3, label in name).
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onPress}
        aria-current={current ? 'page' : undefined}
        aria-label={badgeLabel}
        className={`flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-left text-sm transition-colors ${
          badge > 0 ? 'pr-12' : ''
        } ${current ? 'bg-fill-strong font-semibold text-ink' : 'text-muted hover:bg-fill hover:text-ink'}`}
      >
        <Icon size={18} aria-hidden />
        <span className="min-w-0 flex-1 break-words">{children}</span>
      </button>
      {badge > 0 ? (
        <span aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2">
          <Badge tone="primary" className="tabular-nums">
            {badge > 99 ? '99+' : badge}
          </Badge>
        </span>
      ) : null}
    </div>
  )
}

/** The accessible name of a destination that carries a count: its label and what the count means. */
function badgeLabel(e: SideNavEntry): string | undefined {
  if (e.badge <= 0) return undefined
  if (e.id === 'home') return fmt(S.nav.followUpBadgeAria, { label: e.label, n: e.badge })
  return fmt(S.nav.billingBadgeAria, { label: e.label, n: e.badge })
}
