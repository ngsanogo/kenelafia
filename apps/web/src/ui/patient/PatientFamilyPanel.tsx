import { useCallback, useState } from 'react'
import { Search, X } from 'lucide-react'
import { Button, Card, IconButton, SectionHeading } from '@/ui/common/primitives'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Session } from '@/auth/session'
import type { Patient } from '@kenelafia/domain/entities'
import {
  evaluateMotherLink,
  MAX_MATERNAL_AGE_AT_BIRTH_YEARS,
  MIN_MATERNAL_AGE_AT_BIRTH_YEARS,
  type MotherLinkRefusalReason,
  type MotherLinkWarningReason,
} from '@kenelafia/domain/motherLink'
import { MotherLinkError } from '@kenelafia/domain/errors'
import { clearMotherLink, listChildren, resolveMother, setMotherLink } from '@/repo/patientFamily'
import { ListSkeleton } from '@/ui/common/ListSkeleton'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { formatPatientName, patientAgeLine } from './patientLabels'
import { formatDisplayReadableId } from '@kenelafia/domain/identity'

const TITLE = <SectionHeading title={S.patient.familySection} className="mb-4" />

/**
 * Mother ↔ child links on the patient chart: show the linked mother and the children, each a
 * one-click jump to that record, and let a caregiver link / change / remove the mother.
 *
 * The link is stored one way (`child.motherId`); the reverse (children) is resolved at read through
 * the merge alias set (`listChildren`). Writes go through {@link setMotherLink} so an
 * impossible pick (male "mother", inverted ages, …) is refused before the journalled update.
 */
export function PatientFamilyPanel({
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
  const [linkError, setLinkError] = useState<string | undefined>(undefined)

  // "No mother linked" is a statement about the record, so it waits for the read to settle — and a
  // failed read says so instead of reading as "no mother, no children".
  const loadFamily = useCallback(async () => {
    const current = (await rt.repos.patients.get(patient.id)) ?? patient
    return {
      mother: await resolveMother(rt.repos, current),
      children: await listChildren(rt.db, rt.patientIndex, patient.id),
    }
  }, [rt, patient])
  const { data: family, loadError, reload } = useLoadable(loadFamily)

  async function link(candidate: Patient) {
    setLinkError(undefined)
    try {
      const updated = await setMotherLink(rt.repos, patient.id, candidate.id, session.ctx)
      rt.patientIndex.apply(updated)
      setPicking(false)
      await reload()
    } catch (err) {
      if (err instanceof MotherLinkError) {
        setLinkError(motherLinkRefusalMessage(err.reason))
        return
      }
      throw err
    }
  }

  async function unlink() {
    setLinkError(undefined)
    const updated = await clearMotherLink(rt.repos, patient.id, session.ctx)
    rt.patientIndex.apply(updated)
    await reload()
  }

  if (loadError) return <LoadErrorCard title={TITLE} message={loadError} />
  if (family == null) {
    return (
      <Card>
        {TITLE}
        <ListSkeleton rows={2} />
      </Card>
    )
  }
  const { mother, children } = family

  return (
    <Card>
      {TITLE}
      <div className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">{S.patient.mother}</h3>
          {mother ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <PatientLink patient={mother} onOpen={() => onOpenPatient(mother.id)} />
              <div className="flex gap-1">
                <Button type="button" onPress={() => setPicking(true)}>
                  {S.patient.changeMother}
                </Button>
                <IconButton label={S.patient.unlinkMother} onPress={() => void unlink()}>
                  <X size={16} aria-hidden />
                </IconButton>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-muted">{S.patient.noMother}</span>
              <Button type="button" onPress={() => setPicking(true)}>
                {S.patient.linkMother}
              </Button>
            </div>
          )}
          {linkError ? (
            <p className="text-sm text-alert" role="alert">
              {linkError}
            </p>
          ) : null}
        </div>

        {picking ? (
          <MotherPicker
            rt={rt}
            child={patient}
            onSelect={(p) => void link(p)}
            onCancel={() => {
              setPicking(false)
              setLinkError(undefined)
            }}
          />
        ) : null}

        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink">{S.patient.children}</h3>
          {children.length === 0 ? (
            <p className="text-sm text-muted">{S.patient.noChildren}</p>
          ) : (
            <ul className="flex flex-col">
              {children.map((c) => (
                <li key={c.id}>
                  <PatientLink patient={c} onOpen={() => onOpenPatient(c.id)} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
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

function PatientLink({ patient, onOpen }: { patient: Patient; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="-mx-3 flex min-w-0 flex-wrap items-baseline gap-x-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
    >
      <span className="text-sm font-semibold break-words text-ink">{formatPatientName(patient)}</span>
      <PatientFacts patient={patient} />
    </button>
  )
}

/** Search-and-pick a mother from the in-memory index; impossible candidates stay visible but disabled. */
function MotherPicker({
  rt,
  child,
  onSelect,
  onCancel,
}: {
  rt: AppRuntime
  child: Patient
  onSelect: (p: Patient) => void
  onCancel: () => void
}) {
  const [query, setQuery] = useState('')
  const results = (query.trim() ? rt.patientIndex.search(query) : rt.patientIndex.listRecent()).filter(
    (p) => p.id !== child.id,
  )

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">{S.patient.linkMother}</h3>
        <IconButton label={S.common.cancel} onPress={onCancel}>
          <X size={16} aria-hidden />
        </IconButton>
      </div>
      <PickerSearch value={query} onChange={setQuery} placeholder={S.patient.searchMother} />
      <ul className="flex max-h-64 flex-col overflow-y-auto">
        {results.map((p) => {
          const verdict = evaluateMotherLink(child, p)
          if (!verdict.ok) {
            return (
              <li key={p.id}>
                <DisabledMotherCandidate patient={p} reason={verdict.reason} />
              </li>
            )
          }
          return (
            <li key={p.id}>
              <SelectableMotherCandidate
                patient={p}
                warnings={verdict.warnings}
                onSelect={() => onSelect(p)}
              />
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The picker's search: a filled well like every field, labelled by what it looks for. */
function PickerSearch({
  value,
  onChange,
  placeholder,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
}) {
  return (
    <div className="relative">
      <Search
        size={16}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted"
        aria-hidden
      />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill py-2 pr-3 pl-10 text-base text-ink transition-colors placeholder:text-muted hover:bg-fill-strong"
      />
    </div>
  )
}

function SelectableMotherCandidate({
  patient,
  warnings,
  onSelect,
}: {
  patient: Patient
  warnings: MotherLinkWarningReason[]
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      className="flex w-full flex-col gap-1 rounded-md px-3 py-2 text-left transition-colors hover:bg-fill"
    >
      <span className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-sm font-semibold break-words text-ink">{formatPatientName(patient)}</span>
        <PatientFacts patient={patient} />
      </span>
      {warnings.length > 0 ? (
        <span className="text-sm text-warn">{motherLinkWarningMessage(warnings[0])}</span>
      ) : null}
    </button>
  )
}

/** An impossible mother stays in the list, in the second ink, with the reason written under it. */
function DisabledMotherCandidate({
  patient,
  reason,
}: {
  patient: Patient
  reason: MotherLinkRefusalReason
}) {
  return (
    <div className="flex flex-col gap-1 px-3 py-2" aria-disabled="true">
      <span className="flex flex-wrap items-baseline gap-x-3">
        <span className="text-sm break-words text-muted">{formatPatientName(patient)}</span>
        <PatientFacts patient={patient} />
      </span>
      <span className="text-sm text-alert">{motherLinkRefusalMessage(reason)}</span>
    </div>
  )
}

function motherLinkRefusalMessage(reason: MotherLinkRefusalReason): string {
  switch (reason) {
    case 'self':
      return S.patient.motherLinkSelf
    case 'not-found':
      return S.patient.motherLinkNotFound
    case 'gender-male':
      return S.patient.motherLinkMale
    case 'born-after-child':
      return S.patient.motherLinkBornAfter
    case 'too-young-at-birth':
      return fmt(S.patient.motherLinkTooYoung, { n: MIN_MATERNAL_AGE_AT_BIRTH_YEARS })
    case 'too-old-at-birth':
      return fmt(S.patient.motherLinkTooOld, { n: MAX_MATERNAL_AGE_AT_BIRTH_YEARS })
  }
}

function motherLinkWarningMessage(reason: MotherLinkWarningReason): string {
  switch (reason) {
    case 'gender-not-female':
      return S.patient.motherLinkWarnGender
  }
}
