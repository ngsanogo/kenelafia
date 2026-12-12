import { useMemo, useState, type ReactNode } from 'react'
import { Users, RotateCcw, Check, X, UserCheck, Download, Database } from 'lucide-react'
import { Button, Card, Field, NativeSelect } from '@/ui/common/primitives'
import { fmt, S } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import { type Session, sessionActor, sessionCan, sessionRights } from '@/auth/session'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import { DiagnosisCriterionPicker } from './DiagnosisCriterionPicker'
import { CodedCriterionPicker } from './CodedCriterionPicker'
import { allergenCriterionOptions } from '@/clinical/allergyCatalog'
import { allHistoryAnswers } from '@/clinical/registry'
import { previewCohort } from '@/repo/cohort'
import { exportResearchCohort, CohortTooSmallError, VaultLockedError } from '@/repo/researchExport'
import {
  ProtocolRefRequiredError,
  ForbiddenUsesAckRequiredError,
} from '@kenelafia/domain/researchWarehouse'
import { exportOmopCdm } from '@/repo/omopExport'
import { coveragePercent } from '@kenelafia/omop-cdm/codingCoverage'
import { downloadBlob, downloadTextFile } from '@/ui/common/download'
import { nowIso } from '@/core/clock'
import { userFacingError } from '@/ui/common/errorMessage'
import type { CohortCriteria, CohortPreview, PregnancyCriterion } from '@/reports/cohort'
import { useExportConfirm } from '@/ui/common/ExportConfirmDialog'
import { useLoadable } from '@/ui/common/useLoadable'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'

/**
 * Data/Research module — cohort definition and preview. User sets coded criteria; only counts are
 * shown (match / exportable / excluded). No nominal list, no file at this stage — pseudonymized
 * export comes later, under consent and legal validation.
 * Gated by `research:read` (checked by the caller) and the `research` module.
 *
 * Export opens the shared gate: preview required, then protocol reference +
 * forbidden-uses acknowledgement in the confirmation dialog before any file leaves.
 */
export function CohortPanel({ rt, session }: { rt: AppRuntime; session: Session }) {
  const [ageMin, setAgeMin] = useState('')
  const [ageMax, setAgeMax] = useState('')
  const [gender, setGender] = useState('')
  const [pregnancy, setPregnancy] = useState<'' | PregnancyCriterion>('')
  const [diagnoses, setDiagnoses] = useState<Set<string>>(new Set())
  const [allergens, setAllergens] = useState<Set<string>>(new Set())
  const [histories, setHistories] = useState<Set<string>>(new Set())
  const [studyId, setStudyId] = useState('')

  const allergenOptions = useMemo(() => allergenCriterionOptions(), [])
  const historyOptions = useMemo(() => allHistoryAnswers(), [])
  const [previewRequest, setPreviewRequest] = useState<{
    criteria: CohortCriteria
    studyId?: string
    nonce: number
  } | null>(null)
  const [exporting, setExporting] = useState(false)
  const [omopExporting, setOmopExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const confirmExport = useExportConfirm()

  const canExport = sessionCan(session, 'research:export')
  const dxDisclosed = mayDiscloseDiagnosisCodes()
  const loadPreview = useMemo(
    () => async (): Promise<{ preview: CohortPreview | null }> => {
      if (!previewRequest) return { preview: null }
      return {
        preview: await previewCohort(rt.db, rt.repos, previewRequest.criteria, {
          studyId: previewRequest.studyId,
          readGuard: rt.readGuard,
        }),
      }
    },
    [previewRequest, rt],
  )
  const previewRead = useLoadable(loadPreview)
  const preview = previewRead.data?.preview ?? null
  const busy = previewRequest !== null && previewRead.data === null && !previewRead.loadError
  const exportReady = preview !== null

  function currentCriteria(): CohortCriteria {
    return {
      ageMin: num(ageMin),
      ageMax: num(ageMax),
      gender: gender || undefined,
      pregnancyStatus: pregnancy || undefined,
      diagnosisCodes: diagnoses.size > 0 ? [...diagnoses] : undefined,
      allergenCodes: allergens.size > 0 ? [...allergens] : undefined,
      historyCodes: histories.size > 0 ? [...histories] : undefined,
    }
  }

  function reset() {
    setAgeMin('')
    setAgeMax('')
    setGender('')
    setPregnancy('')
    setDiagnoses(new Set())
    setAllergens(new Set())
    setHistories(new Set())
    setStudyId('')
    setPreviewRequest(null)
    setExportMsg(null)
  }

  function run() {
    setPreviewRequest((prev) => ({
      criteria: currentCriteria(),
      studyId: studyId.trim() || undefined,
      nonce: (prev?.nonce ?? 0) + 1,
    }))
  }

  function researchFacts(kind: 'csv' | 'omop'): string[] {
    const n = String(preview?.eligible ?? 0)
    const facts = [
      kind === 'csv'
        ? S.exportGate.factResearchCsv.replace('{n}', n)
        : S.exportGate.factOmop.replace('{n}', n),
      S.exportGate.factResearchConsent.replace('{excluded}', String(preview?.excludedNoConsent ?? 0)),
    ]
    if (!dxDisclosed) facts.push(S.exportGate.factDxWithheld)
    return facts
  }

  function mapExportError(e: unknown): string {
    if (e instanceof VaultLockedError) return S.cohort.exportVaultLocked
    if (e instanceof CohortTooSmallError) {
      return fmt(S.cohort.exportTooSmall, { n: String(e.size), min: String(e.minimum) })
    }
    if (e instanceof ProtocolRefRequiredError) return S.cohort.protocolRefRequired
    if (e instanceof ForbiddenUsesAckRequiredError) return S.cohort.forbiddenUsesAckRequired
    return userFacingError(e)
  }

  async function doExport() {
    if (!preview) {
      setExportMsg(S.exportGate.previewRequired)
      return
    }
    const gate = await confirmExport({
      sensitivity: 'deidentified',
      title: S.exportGate.titleDeidentified,
      facts: researchFacts('csv'),
      mode: 'research',
    })
    if (!gate.ok || !gate.protocolRef || gate.forbiddenUsesAcknowledged !== true) return

    setExporting(true)
    setExportMsg(null)
    try {
      const result = await exportResearchCohort(
        rt.db,
        rt.repos,
        currentCriteria(),
        {
          ...sessionRights(session),
          actor: sessionActor(session),
          pseudonymKey: session.pseudonymKey,
        },
        {
          studyId: studyId.trim() || undefined,
          readGuard: rt.readGuard,
          protocolRef: gate.protocolRef,
          forbiddenUsesAcknowledged: true,
        },
      )
      if (result.included === 0) {
        setExportMsg(S.cohort.exportEmpty)
        return
      }
      const stamp = nowIso().slice(0, 10)
      downloadTextFile(result.csv, `cohorte-recherche-${stamp}.csv`, 'text/csv')
      downloadTextFile(
        JSON.stringify(result.fhirBundle, null, 2),
        `cohorte-recherche-${stamp}.fhir.json`,
        'application/fhir+json',
      )
      const done = S.cohort.exportDone
        .replace('{n}', String(result.included))
        .replace('{s}', String(result.suppressed))
        .replace('{k}', String(result.k))
      setExportMsg(result.diagnosisCodesWithheld > 0 ? `${done} ${S.cohort.dxWithheld}` : done)
    } catch (e) {
      setExportMsg(mapExportError(e))
    } finally {
      setExporting(false)
    }
  }

  async function doExportOmop() {
    if (!preview) {
      setExportMsg(S.exportGate.previewRequired)
      return
    }
    const gate = await confirmExport({
      sensitivity: 'deidentified',
      title: S.exportGate.titleOmop,
      facts: researchFacts('omop'),
      mode: 'research',
    })
    if (!gate.ok || !gate.protocolRef || gate.forbiddenUsesAcknowledged !== true) return

    setOmopExporting(true)
    setExportMsg(null)
    try {
      const result = await exportOmopCdm(
        rt.db,
        rt.repos,
        currentCriteria(),
        {
          ...sessionRights(session),
          actor: sessionActor(session),
          pseudonymKey: session.pseudonymKey,
        },
        {
          studyId: studyId.trim() || undefined,
          readGuard: rt.readGuard,
          protocolRef: gate.protocolRef,
          forbiddenUsesAcknowledged: true,
        },
      )
      if (result.persons === 0) {
        setExportMsg(S.cohort.omopEmpty)
        return
      }
      downloadBlob(
        new Blob([Uint8Array.from(result.archive.bytes)], { type: 'application/zip' }),
        result.archive.filename,
      )
      const done = S.cohort.omopDone
        .replace('{n}', String(result.persons))
        .replace('{t}', String(result.files.length))
      const cov = result.codingCoverage
      const pct = (ratio: number | null) => {
        const p = coveragePercent(ratio)
        return p == null ? '—' : String(p)
      }
      const coverage = S.cohort.omopCoverage
        .replace('{overall}', pct(cov.overall.ratio))
        .replace('{cond}', pct(cov.byTable.condition_occurrence.ratio))
        .replace('{meas}', pct(cov.byTable.measurement.ratio))
        .replace('{obs}', pct(cov.byTable.observation.ratio))
      const withheld = result.diagnosisCodesWithheld > 0 ? ` ${S.cohort.dxWithheld}` : ''
      setExportMsg(`${done}${withheld} ${coverage}`)
    } catch (e) {
      setExportMsg(mapExportError(e))
    } finally {
      setOmopExporting(false)
    }
  }

  return (
    <Card title={S.cohort.title} description={S.cohort.hint} bodyClassName="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <NumberField label={S.cohort.ageMin} value={ageMin} onChange={setAgeMin} />
        <NumberField label={S.cohort.ageMax} value={ageMax} onChange={setAgeMax} />
        <NativeSelect label={S.cohort.gender} value={gender} onChange={(e) => setGender(e.target.value)}>
          <option value="">{S.cohort.genderAny}</option>
          <option value="female">{S.cohort.genderFemale}</option>
          <option value="male">{S.cohort.genderMale}</option>
          <option value="other">{S.cohort.genderOther}</option>
          <option value="unknown">{S.cohort.genderUnknown}</option>
        </NativeSelect>
        <NativeSelect
          label={S.cohort.pregnancy}
          value={pregnancy}
          onChange={(e) => setPregnancy(e.target.value as '' | PregnancyCriterion)}
        >
          <option value="">{S.cohort.pregnancyAny}</option>
          <option value="any">{S.cohort.pregnancyHas}</option>
          <option value="ongoing">{S.cohort.pregnancyOngoing}</option>
          <option value="completed">{S.cohort.pregnancyCompleted}</option>
        </NativeSelect>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <DiagnosisCriterionPicker selected={diagnoses} onChange={setDiagnoses} />
        <CodedCriterionPicker
          legend={S.cohort.allergens}
          placeholder={S.cohort.allergenSearchPlaceholder}
          suggestionsId="cohort-allergen-suggestions"
          suggestionsLabel={S.cohort.allergenSuggestions}
          hint={S.cohort.allergenPickerHint}
          removeLabel={S.cohort.allergenRemove}
          answers={allergenOptions}
          selected={allergens}
          onChange={setAllergens}
        />
        <CodedCriterionPicker
          legend={S.cohort.histories}
          placeholder={S.cohort.historySearchPlaceholder}
          suggestionsId="cohort-history-suggestions"
          suggestionsLabel={S.cohort.historySuggestions}
          hint={S.cohort.historyPickerHint}
          removeLabel={S.cohort.historyRemove}
          answers={historyOptions}
          selected={histories}
          onChange={setHistories}
        />
      </div>

      <div className="max-w-2xl">
        <Field
          label={S.cohort.studyFilter}
          value={studyId}
          onChange={setStudyId}
          placeholder={S.cohort.studyFilterPlaceholder}
        />
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onPress={run} isDisabled={busy}>
            <Users size={16} aria-hidden /> {busy ? S.cohort.previewing : S.cohort.preview}
          </Button>
          {canExport ? (
            <Button
              onPress={() => void doExport()}
              isDisabled={exporting || omopExporting || !exportReady}
            >
              <Download size={16} aria-hidden /> {exporting ? S.cohort.exporting : S.cohort.exportBtn}
            </Button>
          ) : null}
          {canExport ? (
            <Button
              onPress={() => void doExportOmop()}
              isDisabled={exporting || omopExporting || !exportReady}
            >
              <Database size={16} aria-hidden />{' '}
              {omopExporting ? S.cohort.omopExporting : S.cohort.omopBtn}
            </Button>
          ) : null}
          <Button variant="quiet" onPress={reset} isDisabled={busy || exporting}>
            <RotateCcw size={16} aria-hidden /> {S.cohort.reset}
          </Button>
        </div>
        {canExport && !exportReady ? (
          <p className="text-sm text-muted">{S.exportGate.previewRequired}</p>
        ) : null}
        {previewRead.loadError ? (
          <LoadErrorCard message={previewRead.loadError} onRetry={() => void previewRead.reload()} />
        ) : null}
        {exportMsg ? (
          <p role="status" className="text-sm text-ink">
            {exportMsg}
          </p>
        ) : null}
      </div>

      {preview ? (
        <dl className="grid grid-cols-3 gap-6">
          <Stat
            icon={<Users size={16} aria-hidden />}
            label={S.cohort.matching}
            value={preview.matching}
            tone="ink"
          />
          <Stat
            icon={<UserCheck size={16} aria-hidden />}
            label={S.cohort.eligible}
            value={preview.eligible}
            tone="ok"
          />
          <Stat
            icon={<X size={16} aria-hidden />}
            label={S.cohort.excluded}
            value={preview.excludedNoConsent}
            tone="alert"
          />
        </dl>
      ) : null}

      <div className="flex flex-col gap-1 text-sm text-muted">
        <p className="flex items-start gap-2">
          <span className="flex h-5 shrink-0 items-center text-ink">
            <Check size={16} aria-hidden />
          </span>{' '}
          {S.cohort.noNominative}
        </p>
        {canExport ? <p>{S.cohort.exportGate}</p> : null}
        {canExport ? (
          <p className="flex items-start gap-2">
            <span className="flex h-5 shrink-0 items-center text-ink">
              <Database size={16} aria-hidden />
            </span>{' '}
            {S.cohort.omopHint}
          </p>
        ) : null}
      </div>
    </Card>
  )
}

function num(s: string): number | undefined {
  const n = Number(s)
  return s.trim() !== '' && Number.isFinite(n) ? n : undefined
}

/** A whole-number criterion (an age bound); empty means "no bound". */
function NumberField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (v: string) => void
}) {
  return (
    <label className="flex flex-col gap-2">
      <span className="text-sm font-medium text-ink">{label}</span>
      <input
        type="number"
        min={0}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-10 w-full rounded-t-md border-0 border-b border-edge bg-fill px-3 py-2 text-base text-ink tabular-nums transition-colors hover:bg-fill-strong"
      />
    </label>
  )
}

/** A count, read as a figure: its label (an icon and a word) above, the number in ink. */
function Stat({
  icon,
  label,
  value,
  tone,
}: {
  icon: ReactNode
  label: string
  value: number
  tone: 'ok' | 'alert' | 'ink'
}) {
  const valueCls = tone === 'alert' ? 'text-alert' : 'text-ink'
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <dt className="flex items-center gap-1 text-sm text-muted">
        {icon} {label}
      </dt>
      <dd className={`text-xl font-semibold tabular-nums ${valueCls}`}>{value}</dd>
    </div>
  )
}
