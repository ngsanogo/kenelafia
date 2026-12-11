import { getActiveLocale, LOCALE_IDS, LOCALE_META, S, setUiLocale, type LocaleId } from '@/i18n'
import { Card, SegmentedControl } from '@/ui/common/primitives'

/** Interface language — available to every signed-in user (not admin-only). */
export function LanguagePanel() {
  const current = getActiveLocale()

  function select(id: LocaleId) {
    if (id !== current) setUiLocale(id)
  }

  return (
    <Card title={S.account.language} description={S.account.languageHint}>
      <SegmentedControl
        aria-label={S.account.language}
        options={LOCALE_IDS.map((id) => ({ id, label: LOCALE_META[id].label }))}
        selected={current}
        onSelect={select}
        size="md"
      />
    </Card>
  )
}
