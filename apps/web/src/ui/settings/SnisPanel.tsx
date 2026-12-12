import { useState } from 'react'
import { AlertTriangle, Download } from 'lucide-react'
import { Button, Card, Table, TD_CLASS, TH_CLASS, TR_CLASS } from '@/ui/common/primitives'
import { DateInput } from './DateInput'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { SiteSingleton } from '@kenelafia/domain/identity'
import { localCodeOf } from '@kenelafia/domain/coding'
import {
  buildSnisReport,
  dhis2FileName,
  toDhis2DataValueSet,
  unmappedDhis2Elements,
  type SnisDiagnosis,
  type SnisReport,
} from '@/reports/snis'
import { exportableDiagnosisObservations } from '@/repo/researchData'
import { withoutSuperseded } from '@/repo/clinical'
import { patientsExcludedFromQualityReporting } from '@/repo/consent'
import { survivorLookup } from '@/repo/patients'
import { diagnosisCodesSupplied, diagnosisIcd10 } from '@/clinical/registry'
import { mayDiscloseDiagnosisCodes } from '@/clinical/diagnosisDisclosure'
import { downloadTextFile } from '@/ui/common/download'
import { todayLocalIso } from '@/core/clock'

/**
 * Management dashboard: aggregated SNIS indicators (activity, ANC, ICD-10 morbidity) + DHIS2 export,
 * fully offline, no identifying data. Morbidity counts the ICD-10 codes of the operator's coding
 * pack: without one the panel says so; with one, coded morbidity is disclosed only when clinical
 * content is validated (`mayDiscloseDiagnosisCodes`). DHIS2 UIDs (dataSet/orgUnit/dataElement) must
 * be mapped at deployment.
 */
export function SnisPanel({ rt, site }: { rt: AppRuntime; site: SiteSingleton }) {
  const today = todayLocalIso()
  const monthStart = today.slice(0, 8) + '01'
  const [start, setStart] = useState(monthStart)
  const [end, setEnd] = useState(today)
  const [report, setReport] = useState<SnisReport | null>(null)
  const [busy, setBusy] = useState(false)
  const [excludedCount, setExcludedCount] = useState(0)

  async function generate() {
    setBusy(true)
    try {
      // Hydrate, then read sealed fields: the raw rows carry `type`, `status`, `conceptCode` and
      // `value` only inside `enc`, so `e.type.text` below needs the hydrated row. `del` / `deletedAt`
      // stay cleartext, so the pre-filter is correct and keeps decryption bounded to live rows.
      const [rawEncounters, rawObservations, excludedPatients, survivorOf] = await Promise.all([
        rt.db.encounters.where('del').equals(0).toArray(),
        rt.db.observations.filter((o) => o.deletedAt == null).toArray(),
        patientsExcludedFromQualityReporting(rt.db, rt.repos),
        survivorLookup(rt.db),
      ])
      // A person counts once, and a refusal covers all their visits, those of a merged record included.
      const ofPerson = <T extends { patientId: string }>(rows: T[]): T[] =>
        rows.map((row) => ({ ...row, patientId: survivorOf(row.patientId) }))
      const [allEncounters, allObservations] = await Promise.all([
        rt.repos.encounters.hydrateRows(rawEncounters).then(ofPerson),
        rt.repos.observations.hydrateRows(rawObservations).then(ofPerson),
      ])
      // The `quality` consent gates inclusion (opt-out, see `isExcludedFromQualityReporting`): the
      // report stays complete by default — it is a public-health obligation — but an explicit
      // refusal drops the patient out of the count.
      const encounters = allEncounters.filter((e) => !excludedPatients.has(e.patientId))
      const observations = withoutSuperseded(
        allObservations.filter((o) => !excludedPatients.has(o.patientId)),
      )

      // Never silent: what was removed is stated, otherwise a falling figure looks like a breakdown
      // — or worse, like falling activity. Counts only the patients removed from this report, not
      // every refusal in the facility, since overstating the exclusion would misrepresent an SNIS
      // declaration.
      const withinPeriod = (d: string) => d.slice(0, 10) >= start && d.slice(0, 10) <= end
      const removed = new Set<string>()
      for (const e of allEncounters) {
        if (excludedPatients.has(e.patientId) && withinPeriod(e.periodStart)) removed.add(e.patientId)
      }
      for (const o of allObservations) {
        if (excludedPatients.has(o.patientId) && withinPeriod(o.effectiveDateTime)) {
          removed.add(o.patientId)
        }
      }
      setExcludedCount(removed.size)
      // Coded diagnoses resolved to the coding pack's ICD-10 via SSOT (never superseded or erroneous).
      const diagnoses: SnisDiagnosis[] = []
      for (const o of exportableDiagnosisObservations(observations)) {
        const icd10 = diagnosisIcd10(o.conceptCode, o.value as string)
        if (icd10) diagnoses.push({ icd10, date: o.effectiveDateTime })
      }
      setReport(
        buildSnisReport(
          {
            siteName: site.name,
            periodStart: start,
            periodEnd: end,
            encounters: encounters.map((e) => ({
              patientId: e.patientId,
              typeText: e.type.text ?? localCodeOf(e.type) ?? '',
              date: e.periodStart,
              finished: e.status === 'finished',
            })),
            observations: observations
              .filter((o) => o.status !== 'entered-in-error')
              .map((o) => ({
                patientId: o.patientId,
                conceptCode: o.conceptCode,
                value: o.value,
                date: o.effectiveDateTime,
              })),
            diagnoses,
          },
          {
            discloseDiagnoses: mayDiscloseDiagnosisCodes(),
            diagnosisCodesSupplied: diagnosisCodesSupplied(),
          },
        ),
      )
    } finally {
      setBusy(false)
    }
  }

  function download() {
    if (!report) return
    // The deployment's DHIS2 identifiers live on the site config: a configured org-unit / dataset /
    // dataElement map is applied here, and its absence still exports (with the `-unmapped` marker)
    // rather than blocking.
    const mapping = site.dhis2Mapping ?? {}
    const dvs = toDhis2DataValueSet(report, {
      orgUnit: mapping.orgUnit,
      dataSet: mapping.dataSet,
      elementMap: mapping.elementMap,
    })
    downloadTextFile(
      JSON.stringify(dvs, null, 2),
      dhis2FileName(report, mapping.elementMap),
      'application/json',
    )
  }

  return (
    <Card title={S.snis.title} description={S.snis.hint}>
      <div className="flex flex-wrap items-end gap-4">
        <DateInput label={S.snis.from} value={start} onChange={setStart} />
        <DateInput label={S.snis.to} value={end} onChange={setEnd} />
        <Button onPress={() => void generate()} isDisabled={busy}>
          {busy ? S.snis.computing : S.snis.compute}
        </Button>
      </div>

      {report ? (
        <div className="mt-6 flex flex-col gap-4">
          {excludedCount > 0 ? (
            <p className="flex items-start gap-1 text-sm font-medium text-alert">
              <span className="flex h-5 shrink-0 items-center">
                <AlertTriangle size={16} aria-hidden />
              </span>
              {fmt(S.snis.consentExcluded, { n: excludedCount })}
            </p>
          ) : null}
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-ink">{S.snis.activityTitle}</h3>
            <dl className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-3">
              {report.indicators.map((i) => (
                <div key={i.key}>
                  <dt className="text-sm text-muted">{i.label}</dt>
                  <dd className="mt-1 text-lg font-semibold text-ink tabular-nums">{i.value}</dd>
                </div>
              ))}
            </dl>
          </section>

          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-ink">{S.snis.morbidityTitle}</h3>
            {report.morbidityNeedsCodingPack ? (
              <p className="text-sm text-muted">{S.snis.morbidityNeedsCodingPack}</p>
            ) : null}
            {report.diagnosisCasesWithheld > 0 ? (
              <p className="text-sm font-medium text-alert">
                {fmt(S.snis.dxWithheld, { n: report.diagnosisCasesWithheld })}
              </p>
            ) : null}
            {report.morbidity.length > 0 ? (
              <Table caption={S.snis.morbidityTitle} captionHidden>
                <thead>
                  <tr>
                    <th scope="col" className={TH_CLASS}>
                      {S.snis.morbidityCode}
                    </th>
                    <th scope="col" className={`${TH_CLASS} text-right`}>
                      {S.snis.morbidityCount}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.morbidity.map((m) => (
                    <tr key={m.icd10} className={TR_CLASS}>
                      <td className={`${TD_CLASS} font-mono text-ink`}>{m.icd10}</td>
                      <td className={`${TD_CLASS} text-right text-ink tabular-nums`}>{m.count}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : report.diagnosisCasesWithheld === 0 && !report.morbidityNeedsCodingPack ? (
              <p className="text-sm text-muted">{S.snis.morbidityEmpty}</p>
            ) : null}
          </section>

          {unmappedDhis2Elements(report, site.dhis2Mapping?.elementMap).length > 0 ? (
            <p className="text-sm font-medium text-alert">
              {fmt(S.snis.unmappedElements, {
                n: unmappedDhis2Elements(report, site.dhis2Mapping?.elementMap).length,
              })}
            </p>
          ) : null}
          <div>
            <Button variant="quiet" onPress={download}>
              <Download size={16} aria-hidden /> {fmt(S.snis.exportDhis2, { period: report.period })}
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  )
}
