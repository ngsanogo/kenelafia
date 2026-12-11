/** Boot-guard copy — kept apart from the bundles (which may be what failed to load). */
import type { LocaleId } from './locale'

export interface BootText {
  failed: string
  retry: string
}

export const BOOT_TEXT: Record<LocaleId, BootText> = {
  fr: {
    failed: 'La page n’a pas pu se charger. Vérifiez la connexion, puis réessayez.',
    retry: 'Réessayer',
  },
  en: {
    failed: 'The page could not load. Check the connection, then try again.',
    retry: 'Try again',
  },
}
