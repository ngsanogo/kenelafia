import { LanguageMenu as SharedLanguageMenu } from '@/app/LanguageMenu'
import { P } from './strings'

export function LanguageMenu() {
  return <SharedLanguageMenu labels={{ menu: P.languageMenu }} />
}
