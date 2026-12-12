import { getIntlLocaleTag } from '@/i18n'

const UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const

/** A size for a reader of the screen's language ("8,2 Go" / "8.2 GB"), in the largest unit it fills. */
export function formatBytes(bytes: number): string {
  const step = bytes > 0 ? Math.floor(Math.log10(bytes) / 3) : 0
  const at = Math.min(Math.max(step, 0), UNITS.length - 1)
  return new Intl.NumberFormat(getIntlLocaleTag(), {
    style: 'unit',
    unit: UNITS[at],
    unitDisplay: at === 0 ? 'long' : 'short',
    maximumFractionDigits: at < 2 ? 0 : 1,
  }).format(bytes / 1000 ** at)
}
