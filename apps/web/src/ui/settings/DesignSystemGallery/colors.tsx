import { AlertTriangle, CircleCheck } from 'lucide-react'
import { S, fmt, getIntlLocaleTag } from '@/i18n'
import { contrastRatio, parseColor } from '../contrast'
import { token } from './theme'

type ContrastKind = 'text' | 'ui' | 'decor'

interface ColorRole {
  /** The token name, as in `--color-<name>` and `bg-<name>`. */
  name: string
  role: () => string
  /** The swatch, and the sample written on it (the pair this role is used with), if any. */
  swatch: string
  sample: string | null
  /** The pair whose contrast is measured, and what it must reach. */
  pair: readonly [fg: string, bg: string] | null
  kind: ContrastKind
}

const COLOR_ROLES: readonly ColorRole[] = [
  {
    name: 'page',
    role: () => S.designGallery.roles.page,
    swatch: 'bg-page',
    sample: 'text-ink',
    pair: ['ink', 'page'],
    kind: 'text',
  },
  {
    name: 'surface',
    role: () => S.designGallery.roles.surface,
    swatch: 'bg-surface',
    sample: 'text-ink',
    pair: ['ink', 'surface'],
    kind: 'text',
  },
  {
    name: 'fill',
    role: () => S.designGallery.roles.fill,
    swatch: 'bg-fill',
    sample: 'text-muted',
    pair: ['muted', 'fill'],
    kind: 'text',
  },
  {
    name: 'fill-strong',
    role: () => S.designGallery.roles.fillStrong,
    swatch: 'bg-fill-strong',
    sample: 'text-muted',
    pair: ['muted', 'fill-strong'],
    kind: 'text',
  },
  {
    name: 'line',
    role: () => S.designGallery.roles.line,
    swatch: 'bg-line',
    sample: 'text-ink',
    pair: ['line', 'page'],
    kind: 'decor',
  },
  {
    name: 'edge',
    role: () => S.designGallery.roles.edge,
    swatch: 'bg-edge',
    // A non-text colour: no letters on it, which would claim a text contrast it does not owe.
    sample: null,
    pair: ['edge', 'fill'],
    kind: 'ui',
  },
  {
    name: 'ink',
    role: () => S.designGallery.roles.ink,
    swatch: 'bg-ink',
    sample: 'text-page',
    pair: ['ink', 'page'],
    kind: 'text',
  },
  {
    name: 'muted',
    role: () => S.designGallery.roles.muted,
    swatch: 'bg-muted',
    sample: 'text-page',
    pair: ['muted', 'page'],
    kind: 'text',
  },
  {
    name: 'accent',
    role: () => S.designGallery.roles.accent,
    swatch: 'bg-accent',
    sample: 'text-on-accent',
    pair: ['on-accent', 'accent'],
    kind: 'text',
  },
  {
    name: 'accent-hover',
    role: () => S.designGallery.roles.accentHover,
    swatch: 'bg-accent-hover',
    sample: 'text-on-accent',
    pair: ['on-accent', 'accent-hover'],
    kind: 'text',
  },
  {
    name: 'on-accent',
    role: () => S.designGallery.roles.onAccent,
    swatch: 'bg-on-accent',
    sample: 'text-accent',
    pair: ['on-accent', 'accent'],
    kind: 'text',
  },
  {
    name: 'alert',
    role: () => S.designGallery.roles.alert,
    swatch: 'bg-alert',
    sample: 'text-page',
    pair: ['alert', 'page'],
    kind: 'text',
  },
  {
    name: 'alert-soft',
    role: () => S.designGallery.roles.alertSoft,
    swatch: 'bg-alert-soft',
    sample: 'text-alert',
    pair: ['alert', 'alert-soft'],
    kind: 'text',
  },
  {
    name: 'warn',
    role: () => S.designGallery.roles.warn,
    swatch: 'bg-warn',
    sample: 'text-page',
    pair: ['warn', 'page'],
    kind: 'text',
  },
  {
    name: 'warn-soft',
    role: () => S.designGallery.roles.warnSoft,
    swatch: 'bg-warn-soft',
    sample: 'text-ink',
    pair: ['ink', 'warn-soft'],
    kind: 'text',
  },
  {
    name: 'ok',
    role: () => S.designGallery.roles.ok,
    swatch: 'bg-ok',
    sample: 'text-page',
    pair: ['ok', 'page'],
    kind: 'text',
  },
  {
    name: 'ok-soft',
    role: () => S.designGallery.roles.okSoft,
    swatch: 'bg-ok-soft',
    sample: 'text-ink',
    pair: ['ink', 'ok-soft'],
    kind: 'text',
  },
  {
    name: 'scrim',
    role: () => S.designGallery.roles.scrim,
    swatch: 'bg-scrim',
    sample: null,
    pair: null,
    kind: 'decor',
  },
]

const THRESHOLD: Record<Exclude<ContrastKind, 'decor'>, number> = { text: 4.5, ui: 3 }

/** The measured contrast of a role's pair, and whether it reaches what the role needs. */
function ContrastLine({ role }: { role: ColorRole }) {
  if (!role.pair) return <p className="text-xs text-muted">{S.designGallery.scrimNote}</p>
  const [fgName, bgName] = role.pair
  const fg = parseColor(token(`--color-${fgName}`))
  const bg = parseColor(token(`--color-${bgName}`))
  if (!fg || !bg) return <p className="text-xs text-muted">{S.designGallery.contrastUnread}</p>
  // Truncated, never rounded: 4.47 must not print as a passing 4.5.
  const ratio = Math.floor(contrastRatio(fg, bg) * 10) / 10
  const ratioText = new Intl.NumberFormat(getIntlLocaleTag(), {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(ratio)
  const passes = role.kind === 'decor' || ratio >= THRESHOLD[role.kind]
  const verdict =
    role.kind === 'decor'
      ? S.designGallery.contrastDecor
      : !passes
        ? S.designGallery.contrastFail
        : role.kind === 'text'
          ? S.designGallery.contrastText
          : S.designGallery.contrastUi
  const Icon = passes ? CircleCheck : AlertTriangle
  return (
    <p className="flex items-start gap-1 text-xs text-muted">
      <span className="flex h-4 shrink-0 items-center">
        <Icon size={14} aria-hidden className={passes ? 'text-ink' : 'text-alert'} />
      </span>
      <span>
        <span className="text-ink tabular-nums">
          {fmt(S.designGallery.contrastPair, { fg: fgName, bg: bgName, ratio: ratioText })}
        </span>
        {' · '}
        {verdict}
      </span>
    </p>
  )
}

export function ColorSwatches() {
  return (
    <ul className="grid gap-x-8 gap-y-6 sm:grid-cols-2">
      {COLOR_ROLES.map((role) => (
        <li key={role.name} className="flex items-start gap-3">
          <span
            aria-hidden
            className={`grid size-16 shrink-0 place-items-center rounded-md border border-line text-base font-semibold ${role.swatch} ${role.sample ?? ''}`}
          >
            {role.sample ? S.designGallery.swatchSample : null}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-mono text-sm text-ink">{role.name}</p>
            <p className="text-xs text-muted">{role.role()}</p>
            <ContrastLine role={role} />
          </div>
        </li>
      ))}
    </ul>
  )
}
