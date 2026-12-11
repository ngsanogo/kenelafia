import { fr } from './fr'
import { en } from './en'
import type { Strings } from './fr'
import type { LocaleId } from './locale'

/** Embedded UI bundles — same shape enforced by `Strings`. */
export const BUNDLES: Record<LocaleId, Strings> = {
  fr,
  en,
}

export function bundleFor(locale: LocaleId): Strings {
  return BUNDLES[locale]
}
