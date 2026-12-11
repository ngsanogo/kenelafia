import { useState } from 'react'
import { Card, SegmentedControl } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { readThemePreference, writeThemePreference, type ThemePreference } from '@/app/themePreference'

/** The three appearances, in the order they are offered (Mon profil, the design-system gallery). */
export function themeChoices(): { id: ThemePreference; label: string }[] {
  return [
    { id: 'light', label: S.appearance.light },
    { id: 'dark', label: S.appearance.dark },
    { id: 'system', label: S.appearance.system },
  ]
}

/** Colour appearance — light, dark, or follow the device. */
export function AppearancePanel() {
  const [value, setValue] = useState<ThemePreference>(() => readThemePreference())

  return (
    <Card title={S.appearance.title} description={S.appearance.hint}>
      <SegmentedControl
        aria-label={S.appearance.title}
        options={themeChoices()}
        selected={value}
        onSelect={(id) => {
          setValue(id)
          writeThemePreference(id)
        }}
        size="md"
      />
    </Card>
  )
}
