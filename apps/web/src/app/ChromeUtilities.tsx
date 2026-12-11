import { LanguageMenu } from './LanguageMenu'
import { ThemeMenu, type ThemeMenuLabels } from './ThemeMenu'

export function ChromeUtilities({
  languageMenu,
  appearance,
}: {
  languageMenu: string
  appearance: ThemeMenuLabels
}) {
  return (
    <div className="flex items-center gap-1">
      <LanguageMenu labels={{ menu: languageMenu }} />
      <ThemeMenu labels={appearance} />
    </div>
  )
}
