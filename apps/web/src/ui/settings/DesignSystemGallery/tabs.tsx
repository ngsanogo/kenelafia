import { useState } from 'react'
import { Kbd, SegmentedControl, TabPanel, TabStrip } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'

type GalleryTab = 'summary' | 'visits' | 'documents'

export function TabsSpecimen() {
  const [tab, setTab] = useState<GalleryTab>('summary')
  const tabs = [
    { id: 'summary' as const, label: S.designGallery.tabSummary },
    { id: 'visits' as const, label: S.designGallery.tabVisits, badge: 2 },
    { id: 'documents' as const, label: S.designGallery.tabDocuments, groupStart: true },
  ]
  const current = tabs.find((t) => t.id === tab) ?? tabs[0]
  return (
    <div>
      <TabStrip tabs={tabs} selected={tab} onSelect={setTab} aria-label={S.designGallery.tabsTitle} />
      <TabPanel tabId={tab} selected={tab} className="py-4 text-sm text-ink">
        {fmt(S.designGallery.tabPanel, { tab: current.label })}
      </TabPanel>
    </div>
  )
}

export function SegmentedSpecimen() {
  const [view, setView] = useState<'day' | 'week'>('day')
  return (
    <SegmentedControl
      aria-label={S.designGallery.segmentedTitle}
      options={[
        { id: 'day', label: S.designGallery.segDay },
        { id: 'week', label: S.designGallery.segWeek },
      ]}
      selected={view}
      onSelect={setView}
    />
  )
}

export function KbdSpecimen() {
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted">
      <span className="inline-flex items-center gap-1">
        <Kbd>↑</Kbd>
        <Kbd>↓</Kbd>
        {S.designGallery.kbdMove}
      </span>
      <span className="inline-flex items-center gap-1">
        <Kbd>{S.designGallery.kbdNewKey}</Kbd>
        {S.designGallery.kbdNew}
      </span>
    </p>
  )
}
