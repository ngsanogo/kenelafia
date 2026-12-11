import { useState } from 'react'
import { Button, Table, TD_CLASS, TH_CLASS } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import { DASH, durationMs, lengthPx, pxLabel, token } from './theme'

const TYPE_SIZES = [
  { cls: 'text-xs', role: () => S.designGallery.typeRoles.xs },
  { cls: 'text-sm', role: () => S.designGallery.typeRoles.sm },
  { cls: 'text-base', role: () => S.designGallery.typeRoles.base },
  { cls: 'text-lg', role: () => S.designGallery.typeRoles.lg },
  { cls: 'text-xl', role: () => S.designGallery.typeRoles.xl },
  { cls: 'text-2xl', role: () => S.designGallery.typeRoles.xxl },
] as const

const WEIGHTS = [
  { cls: 'font-normal', name: 'normal', role: () => S.designGallery.weightRoles.normal },
  { cls: 'font-medium', name: 'medium', role: () => S.designGallery.weightRoles.medium },
  { cls: 'font-semibold', name: 'semibold', role: () => S.designGallery.weightRoles.semibold },
] as const

const SPACING_STEPS = [
  { step: 1, bar: 'w-1' },
  { step: 2, bar: 'w-2' },
  { step: 3, bar: 'w-3' },
  { step: 4, bar: 'w-4' },
  { step: 6, bar: 'w-6' },
  { step: 8, bar: 'w-8' },
  { step: 12, bar: 'w-12' },
  { step: 16, bar: 'w-16' },
] as const

/** The one shadow, named as the class that draws it. */
export const OVERLAY_SHADOW = 'shadow-overlay'

const RADII = [
  { cls: 'rounded-sm', name: 'sm', role: () => S.designGallery.radiusRoles.sm },
  { cls: 'rounded-md', name: 'md', role: () => S.designGallery.radiusRoles.md },
  { cls: 'rounded-lg', name: 'lg', role: () => S.designGallery.radiusRoles.lg },
] as const

export function TypeScale() {
  return (
    <Table caption={S.designGallery.typeTitle} captionHidden>
      <thead>
        <tr>
          <th className={TH_CLASS}>{S.designGallery.colToken}</th>
          <th className={TH_CLASS}>{S.designGallery.colValue}</th>
          <th className={TH_CLASS}>{S.designGallery.colRole}</th>
          <th className={TH_CLASS}>{S.designGallery.colSample}</th>
        </tr>
      </thead>
      <tbody>
        {TYPE_SIZES.map(({ cls, role }) => (
          <tr key={cls}>
            <td className={`${TD_CLASS} font-mono`}>{cls}</td>
            <td className={`${TD_CLASS} tabular-nums`}>{pxLabel(token(`--${cls}`))}</td>
            <td className={`${TD_CLASS} text-muted`}>{role()}</td>
            <td className={`${TD_CLASS} ${cls} text-ink`}>{S.designGallery.typeSample}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  )
}

export function Weights() {
  return (
    <ul className="flex flex-col gap-2">
      {WEIGHTS.map(({ cls, name, role }) => (
        <li key={cls} className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <span className={`text-base text-ink ${cls}`}>{S.designGallery.typeSample}</span>
          <span className="font-mono text-sm text-muted">
            {cls} · {token(`--font-weight-${name}`) || DASH}
          </span>
          <span className="text-sm text-muted">{role()}</span>
        </li>
      ))}
    </ul>
  )
}

export function Spacing() {
  const unit = lengthPx(token('--spacing'))
  return (
    <ul className="flex flex-col gap-2">
      {SPACING_STEPS.map(({ step, bar }) => (
        <li key={step} className="flex items-center gap-4">
          <span className="w-12 shrink-0 font-mono text-sm text-muted">{step}</span>
          <span aria-hidden className={`h-4 shrink-0 bg-ink ${bar}`} />
          <span className="text-sm text-ink tabular-nums">
            {unit === null ? DASH : fmt(S.designGallery.px, { n: step * unit })}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function Radii() {
  return (
    <ul className="flex flex-wrap gap-8">
      {RADII.map(({ cls, name, role }) => (
        <li key={cls} className="flex flex-col gap-2">
          <span aria-hidden className={`size-16 bg-fill-strong ${cls}`} />
          <span className="font-mono text-sm text-ink">{cls}</span>
          <span className="text-xs text-muted tabular-nums">
            {pxLabel(token(`--radius-${name}`))} · {role()}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function Motion() {
  const [on, setOn] = useState(false)
  const duration = durationMs(token('--default-transition-duration'))
  return (
    <div className="flex flex-wrap items-center gap-4">
      <span
        aria-hidden
        className={`size-12 rounded-md transition-colors ${on ? 'bg-ink' : 'bg-fill-strong'}`}
      />
      <span className="font-mono text-sm text-ink tabular-nums">
        {duration === null ? DASH : fmt(S.designGallery.motionDuration, { ms: duration })}
      </span>
      <Button variant="quiet" onPress={() => setOn((v) => !v)}>
        {S.designGallery.motionTry}
      </Button>
    </div>
  )
}
