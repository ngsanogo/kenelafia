import { useState, useSyncExternalStore } from 'react'
import { Card, SegmentedControl } from '@/ui/common/primitives'
import { S } from '@/i18n'
import { readThemePreference, writeThemePreference, type ThemePreference } from '@/app/themePreference'
import { themeChoices } from '../AppearancePanel'
import { Group, Item } from './galleryChrome'
import { subscribeToTheme, themeClass } from './theme'
import { ColorSwatches } from './colors'
import { Motion, OVERLAY_SHADOW, Radii, Spacing, TypeScale, Weights } from './scale'
import { ButtonMatrix } from './buttons'
import { FieldStates, NativeSelectStates, SelectFieldStates } from './fields'
import { TableSpecimen } from './table'
import { DialogSpecimen, ToastSpecimen } from './overlays'
import {
  AlertSpecimen,
  BadgeSpecimen,
  EmptyStateSpecimen,
  LoadingSpecimen,
  PatientBannerSpecimen,
} from './feedback'
import { KbdSpecimen, SegmentedSpecimen, TabsSpecimen } from './tabs'

/*
 * The design-system gallery: every token and every base component in every state, on
 * the theme on screen. Developer bench only — SettingsView loads it lazily under `pnpm dev`, so a
 * production build carries none of it.
 *
 * Every value printed here (a contrast ratio, a size in pixels, a duration) is read from the CSS
 * custom properties the page is drawn with, so the gallery cannot drift from
 * packages/config/tailwind/theme.css. Class names are written out in full because Tailwind only
 * generates the classes it finds literally in the source.
 */

export function DesignSystemGallery() {
  // Subscribing re-renders the gallery when the theme flips, so every measured value is re-read.
  useSyncExternalStore(subscribeToTheme, themeClass, () => '')
  const [theme, setTheme] = useState<ThemePreference>(() => readThemePreference())

  return (
    <Card
      title={S.designGallery.title}
      description={S.designGallery.hint}
      action={
        <SegmentedControl
          aria-label={S.appearance.title}
          options={themeChoices()}
          selected={theme}
          onSelect={(id) => {
            setTheme(id)
            writeThemePreference(id)
          }}
        />
      }
    >
      <div className="flex flex-col gap-16">
        <Group title={S.designGallery.tokensTitle}>
          <Item title={S.designGallery.colorsTitle} hint={S.designGallery.colorsHint}>
            <ColorSwatches />
          </Item>
          <Item title={S.designGallery.typeTitle}>
            <TypeScale />
          </Item>
          <Item title={S.designGallery.weightsTitle}>
            <Weights />
          </Item>
          <Item title={S.designGallery.spacingTitle} hint={S.designGallery.spacingHint}>
            <Spacing />
          </Item>
          <Item title={S.designGallery.radiiTitle}>
            <Radii />
          </Item>
          <Item title={S.designGallery.shadowTitle} hint={S.designGallery.shadowHint}>
            <div
              className={`max-w-xs rounded-lg bg-surface p-4 font-mono text-sm text-ink ${OVERLAY_SHADOW}`}
            >
              {OVERLAY_SHADOW}
            </div>
          </Item>
          <Item title={S.designGallery.motionTitle} hint={S.designGallery.motionHint}>
            <Motion />
          </Item>
        </Group>

        <Group title={S.designGallery.componentsTitle}>
          <Item title={S.designGallery.buttonsTitle}>
            <ButtonMatrix />
          </Item>
          <Item title={S.designGallery.fieldTitle}>
            <FieldStates />
          </Item>
          <Item title={S.designGallery.selectFieldTitle}>
            <SelectFieldStates />
          </Item>
          <Item title={S.designGallery.nativeSelectTitle}>
            <NativeSelectStates />
          </Item>
          <Item title={S.designGallery.tableTitle}>
            <TableSpecimen />
          </Item>
          <Item title={S.designGallery.dialogTitle}>
            <DialogSpecimen />
          </Item>
          <Item title={S.designGallery.toastTitle}>
            <ToastSpecimen />
          </Item>
          <Item title={S.designGallery.emptyStateTitle}>
            <EmptyStateSpecimen />
          </Item>
          <Item title={S.designGallery.loadingTitle}>
            <LoadingSpecimen />
          </Item>
          <Item title={S.designGallery.patientBanner} hint={S.designGallery.bannerHint}>
            <PatientBannerSpecimen />
          </Item>
          <Item title={S.designGallery.alertTitle}>
            <AlertSpecimen />
          </Item>
          <Item title={S.designGallery.badgeTitle}>
            <BadgeSpecimen />
          </Item>
          <Item title={S.designGallery.tabsTitle}>
            <TabsSpecimen />
          </Item>
          <Item title={S.designGallery.segmentedTitle}>
            <SegmentedSpecimen />
          </Item>
          <Item title={S.designGallery.kbdTitle}>
            <KbdSpecimen />
          </Item>
        </Group>
      </div>
    </Card>
  )
}
