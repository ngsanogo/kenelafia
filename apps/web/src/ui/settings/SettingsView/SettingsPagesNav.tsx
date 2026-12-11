import { NativeSelect } from '@/ui/common/primitives'
import { S } from '@/i18n'

/**
 * The pages of Settings, in the order an administrator sets a clinic up: the facility itself, what
 * patients are offered, what they are texted, the team, care content, data, the facility's
 * subscription, and last the technical diagnostics an administrator rarely needs.
 */
export const SETTINGS_PAGES = [
  'facility',
  'agenda',
  'messages',
  'team',
  'care',
  'data',
  'subscription',
  'technical',
] as const
export type SettingsPageId = (typeof SETTINGS_PAGES)[number]

/**
 * The pages of Settings this person may open: a list beside the page on a wide screen, a choice
 * at the top on a phone. Only pages holding a section the person may see are listed.
 */
export function SettingsPagesNav({
  pages,
  current,
  onSelect,
}: {
  pages: readonly SettingsPageId[]
  current: SettingsPageId
  onSelect: (page: SettingsPageId) => void
}) {
  return (
    <>
      <div className="lg:hidden">
        <NativeSelect
          label={S.settings.pagesLabel}
          value={current}
          onChange={(e) => onSelect(e.target.value as SettingsPageId)}
        >
          {pages.map((id) => (
            <option key={id} value={id}>
              {S.settings.pages[id].title}
            </option>
          ))}
        </NativeSelect>
      </div>
      <nav
        aria-label={S.settings.pagesLabel}
        className="hidden w-52 shrink-0 lg:sticky lg:top-6 lg:block"
      >
        <ul className="flex flex-col">
          {pages.map((id) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => onSelect(id)}
                aria-current={id === current ? 'page' : undefined}
                className={`flex min-h-9 w-full items-center rounded-md px-3 text-left text-sm break-words transition-colors ${
                  id === current
                    ? 'bg-fill-strong font-semibold text-ink'
                    : 'text-muted hover:bg-fill hover:text-ink'
                }`}
              >
                {S.settings.pages[id].title}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </>
  )
}
