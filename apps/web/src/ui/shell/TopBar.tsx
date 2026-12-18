import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Keyboard, LogOut, Menu } from 'lucide-react'
import { S, fmt } from '@/i18n'
import type { TabModuleId } from '@kenelafia/api-contract'
import type { Session } from '@/auth/session'
import { roleLabel } from '@/auth/roleLabel'
import type { StorageStatus } from '@/app/persist'
import type { SyncEngineSnapshot } from '@/sync/engine'
import { Badge, Button, IconButton, Sheet } from '@/ui/common/primitives'
import type { ModuleUi } from '../modules/contract'
import { ActivePatientChip } from './ActivePatientChip'
import { SyncStatusBadge } from './SyncStatusBadge'

export type WorkspaceTabId = 'home' | 'account' | 'settings' | 'help' | TabModuleId

interface NavEntry {
  id: WorkspaceTabId
  label: string
  /** Count shown beside the label (the cash queue on Facturation); 0 shows nothing. */
  badge: number
  onPress: () => void
}

/**
 * The workspace's bar below a desk-sized screen (Register direction): the facility at the
 * left, the modules as text links, the person and the way out at the right. 56 px high and sticky,
 * so the patient identity band can stick right under it (`top-14`). On a desk-sized screen the side
 * column (SideNav) carries all of this, the workspace draws no bar, and the band sticks to the edge
 * of the page (`lg:top-0`, the same 64rem).
 *
 * The links are the modules this person may open (registry ∩ entitlement ∩ RBAC, decided by the
 * caller); the bar only draws them. When they do not all fit — a phone, a tablet, a facility with
 * every optional module — none is cut: the row steps aside and a menu button opens them in a sheet,
 * with the person and the sign-out.
 */
export function TopBar({
  siteName,
  tab,
  visible,
  showSettings,
  cashQueueBadge,
  followUpBadge,
  session,
  sync,
  storage,
  activePatient,
  onOpenActivePatient,
  onDismissActivePatient,
  onGoHome,
  onGoModule,
  onGoSettings,
  onGoAccount,
  onGoHelp,
  onLogout,
  onShowShortcuts,
}: {
  siteName: string
  tab: WorkspaceTabId
  visible: readonly ModuleUi[]
  showSettings: boolean
  cashQueueBadge: number
  /** Open follow-ups on Accueil (overdue, confirmations, unpaid, recalls). */
  followUpBadge: number
  session: Session
  sync: SyncEngineSnapshot
  storage: StorageStatus | null
  /** Mid-visit patient kept visible when the clinician leaves the chart. */
  activePatient: { id: string; name: string } | null
  onOpenActivePatient: () => void
  onDismissActivePatient: () => void
  onGoHome: () => void
  onGoModule: (id: TabModuleId) => void
  onGoSettings: () => void
  onGoAccount: () => void
  onGoHelp: () => void
  onLogout: () => void | Promise<void>
  onShowShortcuts: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const folded = useFoldsWhenCrowded()
  const shortName = shortDisplayName(session.user.name)

  const entries: NavEntry[] = [
    { id: 'home', label: S.nav.dashboard, badge: followUpBadge, onPress: onGoHome },
    ...visible.map((m) => ({
      id: m.id,
      label: m.label(S),
      badge: m.id === 'billing' ? cashQueueBadge : 0,
      onPress: () => onGoModule(m.id),
    })),
    ...(showSettings
      ? [{ id: 'settings' as const, label: S.nav.settings, badge: 0, onPress: onGoSettings }]
      : []),
  ]

  // Choosing a destination from the sheet closes it: the person came to go somewhere.
  const fromMenu = (fn: () => void) => () => {
    setMenuOpen(false)
    fn()
  }

  return (
    <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center gap-4 border-b border-line bg-page px-4 sm:px-6">
      {/* Brand opens the public home; the facility name stays the workplace context. */}
      <div
        className={`max-w-56 min-w-0 items-center gap-2 ${activePatient ? 'hidden sm:flex' : 'flex'}`}
      >
        <a
          href="/"
          className="inline-flex shrink-0 items-center gap-2 rounded-md text-sm font-semibold text-accent no-underline underline-offset-2 hover:underline"
          aria-label={S.topBar.publicHomeAria}
        >
          <img src="/favicon.svg" alt="" width={20} height={20} className="size-5" />
        </a>
        <span
          className="min-w-0 text-sm leading-tight font-semibold break-words text-ink"
          title={siteName}
        >
          {siteName}
        </span>
      </div>

      {/* Folded, the row stays laid out but unseen (and out of the tab order and the
          accessibility tree), so it can be measured again when the window grows. */}
      <nav
        ref={folded.navRef}
        aria-label={S.topBar.mainNav}
        className={`flex min-w-0 flex-1 self-stretch overflow-hidden ${folded.on ? 'invisible' : ''}`}
      >
        <ul ref={folded.listRef} className="flex shrink-0 gap-4">
          {entries.map((e) => (
            <li key={e.id} className="flex items-center gap-2">
              <BarLink current={tab === e.id} onPress={e.onPress} badgeLabel={badgeLabel(e)}>
                {e.label}
              </BarLink>
              {/* Beside the link, not in it: its visible words stay the start of its name. */}
              <span aria-hidden className="flex">
                <CountBadge n={e.badge} />
              </span>
            </li>
          ))}
        </ul>
      </nav>

      <div className="flex shrink-0 items-center gap-3 self-stretch">
        {activePatient ? (
          <ActivePatientChip
            name={activePatient.name}
            onOpen={onOpenActivePatient}
            onDismiss={onDismissActivePatient}
          />
        ) : null}
        <SyncStatusBadge sync={sync} storage={storage} />
        <div className="hidden gap-1 self-stretch lg:flex">
          {/* The person's name is the way to their profile; the hidden words say so to a reader. */}
          <BarLink current={tab === 'account'} onPress={onGoAccount}>
            {shortName}
            <span className="sr-only">, {S.nav.account}</span>
          </BarLink>
          <IconButton label={S.shortcuts.title} onPress={onShowShortcuts} className="self-center">
            <Keyboard size={18} aria-hidden />
          </IconButton>
          <IconButton
            label={S.header.logoutAria}
            onPress={() => {
              void onLogout()
            }}
            className="self-center"
          >
            <LogOut size={18} aria-hidden />
          </IconButton>
        </div>
        {/* A wrapper carries the display: the button's own `inline-flex` would outrank `hidden`. */}
        <div className={folded.on ? 'flex items-center' : 'hidden'}>
          <IconButton label={S.topBar.openMenu} onPress={() => setMenuOpen(true)}>
            <Menu size={20} aria-hidden />
          </IconButton>
        </div>
      </div>

      {menuOpen ? (
        <Sheet onClose={() => setMenuOpen(false)} title={siteName}>
          <nav aria-label={S.topBar.mainNav}>
            <ul className="flex flex-col gap-1">
              {[
                ...entries,
                { id: 'help' as const, label: S.nav.help, badge: 0, onPress: onGoHelp },
                { id: 'account' as const, label: S.nav.account, badge: 0, onPress: onGoAccount },
              ].map((e) => (
                <li key={e.id} className="relative">
                  <MenuLink
                    current={tab === e.id}
                    onPress={fromMenu(e.onPress)}
                    badgeLabel={badgeLabel(e)}
                  >
                    {e.label}
                  </MenuLink>
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2"
                  >
                    <CountBadge n={e.badge} />
                  </span>
                </li>
              ))}
            </ul>
          </nav>
          <div className="mt-8 flex flex-col gap-4">
            <p className="text-sm">
              <span className="block font-semibold break-words text-ink">{session.user.name}</span>
              <span className="block text-muted">{roleLabel(session.user.role)}</span>
            </p>
            <a
              href="/"
              className="inline-flex min-h-11 items-center gap-2 self-start text-sm font-medium text-accent no-underline underline-offset-2 hover:underline"
              aria-label={S.topBar.publicHomeAria}
            >
              <img src="/favicon.svg" alt="" width={20} height={20} className="size-5" />
              {S.nav.publicSite}
            </a>
            <Button
              onPress={fromMenu(() => {
                void onLogout()
              })}
              className="self-start"
            >
              <LogOut size={16} aria-hidden />
              {S.header.logoutAria}
            </Button>
          </div>
        </Sheet>
      ) : null}
    </header>
  )
}

/**
 * Whether the row of links is wider than the room the bar leaves it. Measured, not guessed from a
 * breakpoint: the room depends on the facility's name, the person's name and how many modules
 * this person sees, and a link pushed off the bar would be a destination nobody can find.
 */
function useFoldsWhenCrowded() {
  const navRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [on, setOn] = useState(false)
  useLayoutEffect(() => {
    const nav = navRef.current
    const list = listRef.current
    // No observer (a test DOM): the row stays unfolded, which is the case every test reads.
    if (!nav || !list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setOn(list.scrollWidth > nav.clientWidth))
    observer.observe(nav)
    observer.observe(list)
    return () => observer.disconnect()
  }, [])
  return { navRef, listRef, on }
}

/** The accessible name of a link that carries a count: the label and what the count means. */
function badgeLabel(e: NavEntry): string | undefined {
  if (e.badge <= 0) return undefined
  if (e.id === 'home') return fmt(S.nav.followUpBadgeAria, { label: e.label, n: e.badge })
  if (e.id === 'billing') return fmt(S.nav.billingBadgeAria, { label: e.label, n: e.badge })
  return fmt(S.nav.billingBadgeAria, { label: e.label, n: e.badge })
}

function CountBadge({ n }: { n: number }) {
  if (n <= 0) return null
  return (
    <Badge tone="primary" className="tabular-nums">
      {n > 99 ? '99+' : n}
    </Badge>
  )
}

/** A link of the bar: the current one is ink and semibold with an ink bar under it. */
function BarLink({
  current,
  onPress,
  badgeLabel,
  children,
}: {
  current: boolean
  onPress: () => void
  badgeLabel?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-current={current ? 'page' : undefined}
      aria-label={badgeLabel}
      className={`inline-flex min-h-11 items-center gap-2 border-y-2 border-t-transparent text-sm whitespace-nowrap transition-colors ${
        current
          ? 'border-b-ink font-semibold text-ink'
          : 'border-b-transparent text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

/** A line of the phone menu: the current one is a well in ink, as a selected row is. */
function MenuLink({
  current,
  onPress,
  badgeLabel,
  children,
}: {
  current: boolean
  onPress: () => void
  badgeLabel?: string
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onPress}
      aria-current={current ? 'page' : undefined}
      aria-label={badgeLabel}
      className={`flex min-h-12 w-full items-center justify-between gap-2 rounded-md px-3 text-left text-base text-ink transition-colors ${
        current ? 'bg-fill-strong font-semibold' : 'hover:bg-fill'
      }`}
    >
      {children}
    </button>
  )
}

/**
 * Courtesy titles written in front of a name. They are kept in the short name ("Dr Traoré"); "Dr
 * Driver" is a first name, not a title alone.
 */
const COURTESY_TITLES = new Set(['dr', 'dr.', 'pr', 'pr.', 'mme', 'mlle', 'm.', 'me', 'mr', 'mrs', 'ms'])

/** The name as the bar writes it: the first name, with its courtesy title when there is one. */
export function shortDisplayName(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length > 1 && COURTESY_TITLES.has(words[0].toLowerCase())) {
    return `${words[0]} ${words[1]}`
  }
  return words[0] ?? name
}
