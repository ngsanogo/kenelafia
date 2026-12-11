import { useCallback, useState } from 'react'
import { Search, X } from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  IconButton,
  NumberInput,
  SectionHeading,
  SelectField,
  type SelectOption,
} from '@/ui/common/primitives'
import { S } from '@/i18n'
import { newUuid } from '@/core/ids'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type {
  HouseholdHousing,
  Patient,
  RoofType,
  UtilityAccess,
  WallMaterial,
} from '@kenelafia/domain/entities'
import { householdHeadOf, householdHousing, listHouseholdMembers } from '@/repo/patientHousehold'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { formatPatientName, patientAgeLine } from './patientLabels'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'

const TITLE = <SectionHeading title={S.patient.householdSection} className="mb-4" />

/**
 * Household grouping on the patient chart: the members of this patient's household, the
 * head-of-household badge, and the actions to add a member, join/leave, and (un)mark the head.
 *
 * The grouping is stored as a shared `householdId` on each member (sealed), not a roster entity; the
 * member list is derived at read from the in-memory index (`listHouseholdMembers`), the same way
 * children are derived from `motherId`. Every mutation is a normal, journalled patient update:
 * `householdId` is cleared with `''` (a real change) not `undefined` (which the repository drops), and
 * `householdHead` is toggled with an explicit boolean for the same reason.
 */
export function PatientHouseholdPanel({
  rt,
  session,
  patient,
  onOpenPatient,
}: {
  rt: AppRuntime
  session: Session
  patient: Patient
  onOpenPatient: (id: string) => void
}) {
  const [picking, setPicking] = useState(false)

  // The chart passes a snapshot; re-read so householdId/householdHead reflect edits made here. The
  // roster waits for that read: "no household" is a statement about the record, and a failed read
  // must say so rather than show an empty household.
  const loadHousehold = useCallback(async () => {
    const fresh = (await rt.repos.patients.get(patient.id)) ?? patient
    const householdId = fresh.householdId?.trim()
    return {
      current: fresh,
      members: householdId ? listHouseholdMembers(rt.patientIndex, householdId) : [],
    }
  }, [rt, patient])
  const { data: household, loadError, reload } = useLoadable(loadHousehold)

  if (loadError) return <LoadErrorCard title={TITLE} message={loadError} />
  if (household == null) {
    return (
      <Card>
        {TITLE}
        <ListSkeleton rows={2} />
      </Card>
    )
  }
  const { current, members } = household

  const inHousehold = !!current.householdId?.trim()
  const memberIds = new Set(members.map((m) => m.id))
  // The one head the grouping view resolves (deterministic among multiple flagged heads), so two
  // offline stations that each flagged a head still show a single badge.
  const head = householdHeadOf(members)

  /** Add a patient to this household, creating the household on the first member if needed. */
  async function addMember(memberId: string) {
    setPicking(false)
    // A blank id (never set, or a cleared household) counts as none: mint a fresh key and stamp this
    // patient in first. `?? ''` normalizes, then `=== ''` decides — `??` alone would keep a stale ''.
    const existing = current.householdId?.trim() ?? ''
    const householdId = existing === '' ? newUuid() : existing
    if (existing === '') {
      const self = await rt.repos.patients.update(current.id, { householdId }, session.ctx)
      rt.patientIndex.apply(self)
    }
    const added = await rt.repos.patients.update(memberId, { householdId }, session.ctx)
    rt.patientIndex.apply(added)
    await reload()
  }

  /** Toggle whether this patient is the head of their household (explicit boolean, never undefined). */
  async function toggleHead() {
    const next = current.householdHead !== true
    const updated = await rt.repos.patients.update(current.id, { householdHead: next }, session.ctx)
    rt.patientIndex.apply(updated)
    await reload()
  }

  async function leaveHousehold() {
    // '' clears the link (a real change); head is cleared only if it was set (avoid an idle HLC bump).
    const updated = await rt.repos.patients.update(
      current.id,
      { householdId: '', householdHead: current.householdHead ? false : undefined },
      session.ctx,
    )
    rt.patientIndex.apply(updated)
    await reload()
  }

  /**
   * Records the household dwelling on the head (§7.3): the dwelling is one shared attribute of the
   * household, anchored on its reference person, so it is written to the head's record even when
   * edited from another member's chart. Requires a head — the anchor.
   */
  async function saveHousing(housing: HouseholdHousing) {
    if (!head) return
    const updated = await rt.repos.patients.update(head.id, { housing }, session.ctx)
    rt.patientIndex.apply(updated)
    await reload()
  }

  return (
    <Card>
      {TITLE}

      {inHousehold ? (
        <div className="flex flex-col gap-6">
          <ul className="flex flex-col">
            {members.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-x-3">
                <MemberLink
                  patient={m}
                  isSelf={m.id === current.id}
                  onOpen={() => onOpenPatient(m.id)}
                />
                {head?.id === m.id ? <Badge>{S.patient.householdHeadBadge}</Badge> : null}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onPress={() => setPicking(true)}>
              {S.patient.addHouseholdMember}
            </Button>
            <Button type="button" variant="quiet" onPress={() => void toggleHead()}>
              {current.householdHead ? S.patient.unsetHead : S.patient.setHead}
            </Button>
            <Button type="button" variant="quiet" onPress={() => void leaveHousehold()}>
              {S.patient.leaveHousehold}
            </Button>
          </div>
          {picking ? (
            <MemberPicker
              rt={rt}
              excludeIds={new Set([current.id, ...memberIds])}
              onSelect={(p) => void addMember(p.id)}
              onCancel={() => setPicking(false)}
            />
          ) : null}
          <HousingSection
            housing={householdHousing(members)}
            hasHead={head != null}
            onSave={(h) => void saveHousing(h)}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted">{S.patient.noHousehold}</span>
            <Button type="button" onPress={() => setPicking(true)}>
              {S.patient.addHouseholdMember}
            </Button>
          </div>
          {picking ? (
            <MemberPicker
              rt={rt}
              excludeIds={new Set([current.id, ...memberIds])}
              onSelect={(p) => void addMember(p.id)}
              onCancel={() => setPicking(false)}
            />
          ) : null}
        </div>
      )}
    </Card>
  )
}

/** The facts that tell two people of the same name apart: age and record number. */
function PatientFacts({ patient }: { patient: Patient }) {
  return (
    <span className="text-sm text-muted">
      {patientAgeLine(patient)} ·{' '}
      <span className="tabular-nums">
        {formatDisplayReadableId(patient.readableId, patient.provisionalIdentity)}
      </span>
    </span>
  )
}

function MemberLink({
  patient,
  isSelf,
  onOpen,
}: {
  patient: Patient
  isSelf: boolean
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="-mx-3 flex min-w-0 flex-wrap items-baseline gap-x-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
    >
      <span className="text-sm font-semibold break-words text-ink">
        {formatPatientName(patient)}
        {isSelf ? <span className="font-normal text-muted"> · {S.patient.householdSelf}</span> : null}
      </span>
      <PatientFacts patient={patient} />
    </button>
  )
}

// Built once from the active locale bundle, like the other option lists (BirthDateField): the UI
// language is fixed for the session. Keys are the technical enum values; labels are locale content.
const WALL_OPTIONS: SelectOption[] = Object.entries(S.patient.wallMaterials).map(([key, label]) => ({
  key,
  label,
}))
const ROOF_OPTIONS: SelectOption[] = Object.entries(S.patient.roofTypes).map(([key, label]) => ({
  key,
  label,
}))
const UTILITY_OPTIONS: SelectOption[] = Object.entries(S.patient.utilityAccess).map(([key, label]) => ({
  key,
  label,
}))

/** Keep only the recorded attributes: drop empty numbers and `unknown` utility access (= not recorded). */
function compactHousing(d: HouseholdHousing): HouseholdHousing {
  const clean: HouseholdHousing = {}
  if (d.latitude != null && !Number.isNaN(d.latitude)) clean.latitude = d.latitude
  if (d.longitude != null && !Number.isNaN(d.longitude)) clean.longitude = d.longitude
  if (d.altitude != null && !Number.isNaN(d.altitude)) clean.altitude = d.altitude
  if (d.wallMaterial) clean.wallMaterial = d.wallMaterial
  if (d.roofType) clean.roofType = d.roofType
  if (d.waterAccess && d.waterAccess !== 'unknown') clean.waterAccess = d.waterAccess
  if (d.electricityAccess && d.electricityAccess !== 'unknown')
    clean.electricityAccess = d.electricityAccess
  if (d.sanitationAccess && d.sanitationAccess !== 'unknown') clean.sanitationAccess = d.sanitationAccess
  return clean
}

/**
 * The household dwelling (§7.3): a read summary and a compact edit form. Editing is offered
 * only when a head exists (the anchor the value is written to); otherwise the panel points the user at
 * designating one. Every field is optional.
 */
function HousingSection({
  housing,
  hasHead,
  onSave,
}: {
  housing: HouseholdHousing | undefined
  hasHead: boolean
  onSave: (h: HouseholdHousing) => void
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<HouseholdHousing>(housing ?? {})

  function open() {
    setDraft(housing ?? {}) // start from the stored value, not a stale draft
    setEditing(true)
  }
  function submit() {
    onSave(compactHousing(draft))
    setEditing(false)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{S.patient.dwellingSection}</h3>
        {hasHead ? (
          <Button type="button" onPress={editing ? submit : open}>
            {editing ? S.common.save : S.patient.editDwelling}
          </Button>
        ) : null}
      </div>

      {!hasHead ? (
        <p className="text-sm text-muted">{S.patient.dwellingNeedsHead}</p>
      ) : editing ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberInput
            label={S.patient.dwellingLatitude}
            value={draft.latitude ?? NaN}
            onChange={(n) => setDraft({ ...draft, latitude: Number.isNaN(n) ? undefined : n })}
            minValue={-90}
            maxValue={90}
            formatOptions={{ maximumFractionDigits: 6, useGrouping: false }}
          />
          <NumberInput
            label={S.patient.dwellingLongitude}
            value={draft.longitude ?? NaN}
            onChange={(n) => setDraft({ ...draft, longitude: Number.isNaN(n) ? undefined : n })}
            minValue={-180}
            maxValue={180}
            formatOptions={{ maximumFractionDigits: 6, useGrouping: false }}
          />
          <NumberInput
            label={S.patient.dwellingAltitude}
            value={draft.altitude ?? NaN}
            onChange={(n) => setDraft({ ...draft, altitude: Number.isNaN(n) ? undefined : n })}
            formatOptions={{ maximumFractionDigits: 0, useGrouping: false }}
          />
          <SelectField
            label={S.patient.dwellingWallMaterial}
            options={WALL_OPTIONS}
            selectedKey={draft.wallMaterial ?? ''}
            onChange={(k) => setDraft({ ...draft, wallMaterial: k ? (k as WallMaterial) : undefined })}
          />
          <SelectField
            label={S.patient.dwellingRoofType}
            options={ROOF_OPTIONS}
            selectedKey={draft.roofType ?? ''}
            onChange={(k) => setDraft({ ...draft, roofType: k ? (k as RoofType) : undefined })}
          />
          <SelectField
            label={S.patient.dwellingWater}
            options={UTILITY_OPTIONS}
            selectedKey={draft.waterAccess ?? 'unknown'}
            onChange={(k) => setDraft({ ...draft, waterAccess: k as UtilityAccess })}
          />
          <SelectField
            label={S.patient.dwellingElectricity}
            options={UTILITY_OPTIONS}
            selectedKey={draft.electricityAccess ?? 'unknown'}
            onChange={(k) => setDraft({ ...draft, electricityAccess: k as UtilityAccess })}
          />
          <SelectField
            label={S.patient.dwellingSanitation}
            options={UTILITY_OPTIONS}
            selectedKey={draft.sanitationAccess ?? 'unknown'}
            onChange={(k) => setDraft({ ...draft, sanitationAccess: k as UtilityAccess })}
          />
        </div>
      ) : (
        <HousingSummary housing={housing} />
      )}
    </div>
  )
}

/** Read-only list of the recorded dwelling attributes, or a hint when none is recorded. */
function HousingSummary({ housing }: { housing: HouseholdHousing | undefined }) {
  const rows: { label: string; value: string }[] = []
  if (housing?.latitude != null && housing.longitude != null) {
    rows.push({
      label: `${S.patient.dwellingLatitude} / ${S.patient.dwellingLongitude}`,
      value: `${housing.latitude}, ${housing.longitude}`,
    })
  }
  if (housing?.altitude != null) {
    rows.push({ label: S.patient.dwellingAltitude, value: String(housing.altitude) })
  }
  if (housing?.wallMaterial) {
    rows.push({
      label: S.patient.dwellingWallMaterial,
      value: S.patient.wallMaterials[housing.wallMaterial],
    })
  }
  if (housing?.roofType) {
    rows.push({ label: S.patient.dwellingRoofType, value: S.patient.roofTypes[housing.roofType] })
  }
  if (housing?.waterAccess && housing.waterAccess !== 'unknown') {
    rows.push({ label: S.patient.dwellingWater, value: S.patient.utilityAccess[housing.waterAccess] })
  }
  if (housing?.electricityAccess && housing.electricityAccess !== 'unknown') {
    rows.push({
      label: S.patient.dwellingElectricity,
      value: S.patient.utilityAccess[housing.electricityAccess],
    })
  }
  if (housing?.sanitationAccess && housing.sanitationAccess !== 'unknown') {
    rows.push({
      label: S.patient.dwellingSanitation,
      value: S.patient.utilityAccess[housing.sanitationAccess],
    })
  }
  if (rows.length === 0) return <p className="text-sm text-muted">{S.patient.dwellingNone}</p>
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-muted">{r.label}</dt>
          <dd className="break-words text-ink tabular-nums">{r.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Search-and-pick a household member from the in-memory index, excluding self and existing members. */
function MemberPicker({
  rt,
  excludeIds,
  onSelect,
  onCancel,
}: {
  rt: AppRuntime
  excludeIds: ReadonlySet<string>
  onSelect: (p: Patient) => void
  onCancel: () => void
}) {
  const [query, setQuery] = useState('')
  const results = (query.trim() ? rt.patientIndex.search(query) : rt.patientIndex.listRecent()).filter(
    (p) => !excludeIds.has(p.id),
  )

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{S.patient.addHouseholdMember}</h3>
        <IconButton label={S.common.cancel} onPress={onCancel}>
          <X size={16} aria-hidden />
        </IconButton>
      </div>
      <div className="relative">
        <Search
          size={16}
          className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
          aria-hidden
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={S.patient.searchHouseholdMember}
          aria-label={S.patient.searchHouseholdMember}
          className="min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill py-2 pr-3 pl-10 text-base text-ink transition-colors placeholder:text-muted hover:bg-fill-strong"
        />
      </div>
      <ul className="flex max-h-64 flex-col overflow-y-auto">
        {results.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onSelect(p)}
              className="flex w-full flex-wrap items-baseline gap-x-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
            >
              <span className="text-sm font-semibold break-words text-ink">{formatPatientName(p)}</span>
              <PatientFacts patient={p} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
