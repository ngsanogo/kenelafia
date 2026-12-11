import type { LocaleId } from './locale'

/**
 * Names of the languages a facility may say it speaks (`BookingPolicy.languages`), for when the
 * browser's own `Intl.DisplayNames` table lacks one and would otherwise show the bare code.
 */
const FALLBACK: Record<LocaleId, Readonly<Record<string, string>>> = {
  fr: {
    fr: 'français',
    en: 'anglais',
    ar: 'arabe',
    bm: 'bambara',
    wo: 'wolof',
    ff: 'peul',
    ha: 'haoussa',
    dyu: 'dioula',
    mos: 'mooré',
    sw: 'swahili',
    yo: 'yoruba',
    pt: 'portugais',
  },
  en: {
    fr: 'French',
    en: 'English',
    ar: 'Arabic',
    bm: 'Bambara',
    wo: 'Wolof',
    ff: 'Fula',
    ha: 'Hausa',
    dyu: 'Dyula',
    mos: 'Mossi',
    sw: 'Swahili',
    yo: 'Yoruba',
    pt: 'Portuguese',
  },
}

/** A language's name in `locale`: the browser's when it has one, ours otherwise, the code last. */
export function languageNameIn(locale: LocaleId, code: string): string {
  try {
    const named = new Intl.DisplayNames([locale], { type: 'language' }).of(code)
    if (named && named !== code) return named
  } catch {
    // An engine without DisplayNames: the table below answers.
  }
  return FALLBACK[locale][code] ?? code
}
