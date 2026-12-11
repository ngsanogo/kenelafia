import { useCallback, useMemo } from 'react'
import { Activity, AlertTriangle, CircleCheck } from 'lucide-react'
import { Card, SectionHeading } from '@/ui/common/primitives'
import { TrendChart, type TrendPoint } from '../charts/TrendChart'
import { dateAxisLabels, minAxisSpanFor } from '../charts/axis'
import { BloodPressureTrendChart } from '../charts/BloodPressureTrendChart'
import { referenceBandFor } from '@/clinical/referenceBands'
import { isPediatricAge } from '@/clinical/thresholdAge'
import { ageYears } from '@kenelafia/domain/birthDate'
import { S, fmt } from '@/i18n'
import type { AppRuntime } from '@/app/runtime'
import type { Patient } from '@kenelafia/domain/entities'
import { encounterListAccessForSession, listEncounters, patientObservations } from '@/repo/clinical'
import type { Session } from '@/auth/session'
import { buildPatientVitals, isBloodPressureSeries } from '@/clinical/vitalsSeries'
import {
  growthBandLabel,
  growthBmiBandLabel,
  growthEntryAlertTone,
  growthHeadCircBandLabel,
  type GrowthBand,
} from '@/clinical/growthLabels'
import {
  bmiForAgeDisplay,
  headCircumferenceForAgeDisplay,
  heightForAgeDisplay,
  weightForAgeDisplay,
  weightForLengthDisplay,
} from '@/clinical/growthDisplay'
import {
  bmiForAgeReferenceCurves,
  headCircumferenceForAgeReferenceCurves,
  heightForAgeReferenceCurves,
  weightForAgeReferenceCurves,
  weightForLengthReferenceCurves,
} from '@/clinical/growthReference'
import { LoadErrorCard } from '@/ui/common/LoadErrorCard'
import { useLoadable } from '@/ui/common/useLoadable'
import { StatusMark } from './registerParts'

const WEIGHT_CONCEPT_CODE = 'poids'
const HEIGHT_CONCEPT_CODE = 'taille'
const BMI_CONCEPT_CODE = 'imc'
const HEAD_CIRCUMFERENCE_CONCEPT_CODE = 'perimetre-cranien'

/** One growth indicator: its z-score, then the band it falls in as an icon and a word. */
function ZScoreLine({ text, band, label }: { text: string; band: GrowthBand; label: string }) {
  const tone = band === 'normal' ? 'muted' : growthEntryAlertTone(band) === 'error' ? 'alert' : 'warn'
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="tabular-nums text-ink">{text}</span>
      <StatusMark icon={band === 'normal' ? CircleCheck : AlertTriangle} tone={tone}>
        {label}
      </StatusMark>
    </li>
  )
}

/**
 * Patient longitudinal follow-up (all visits): vital charts (weight, height, BP, pulse, BMI,
 * temperature…) — core record data, visible on open, fully offline (pure SVG).
 * Shows only if at least one vital measured ≥ 2 times (otherwise `null`, no noise).
 */
export function PatientTrendsPanel({
  rt,
  session,
  patient,
}: {
  rt: AppRuntime
  session: Session
  patient: Pick<Patient, 'id' | 'birthDate' | 'gender'>
}) {
  const loadSeries = useCallback(async () => {
    const [encounters, observations] = await Promise.all([
      listEncounters(rt.db, rt.repos, patient.id, undefined, encounterListAccessForSession(session)),
      patientObservations(rt.db, rt.repos, patient.id),
    ])
    return buildPatientVitals(encounters, observations)
  }, [rt, patient.id, session])
  // Hidden when there is nothing to chart — but a failed read is not "nothing to chart".
  const { data: series, loadError, reload } = useLoadable(loadSeries)
  const bandCtx = useMemo(
    () => ({ ageYears: ageYears(patient.birthDate), sex: patient.gender }),
    [patient.birthDate, patient.gender],
  )
  const pediatricNoBands = isPediatricAge(bandCtx.ageYears)

  const wfa = useMemo(() => weightForAgeDisplay(series, patient), [series, patient])
  const hfa = useMemo(() => heightForAgeDisplay(series, patient), [series, patient])
  const wfl = useMemo(() => weightForLengthDisplay(series, patient), [series, patient])
  const bfa = useMemo(() => bmiForAgeDisplay(series, patient), [series, patient])
  const hcfa = useMemo(() => headCircumferenceForAgeDisplay(series, patient), [series, patient])

  const lengthByDate = useMemo(() => {
    const height = series?.find(
      (s) => !isBloodPressureSeries(s) && s.conceptCode === HEIGHT_CONCEPT_CODE,
    )
    if (!height || isBloodPressureSeries(height)) return null
    return new Map(height.points.map((p) => [p.date, p.value]))
  }, [series])

  const heading = {
    title: S.patient.trendsTitle,
    icon: <Activity size={16} />,
    description: pediatricNoBands ? S.patient.trendsPediatricHint : S.patient.trendsHint,
  }

  if (loadError) {
    return (
      <LoadErrorCard
        title={<SectionHeading {...heading} className="mb-4" />}
        message={loadError}
        onRetry={() => void reload()}
      />
    )
  }
  if (!series || series.length === 0) return null

  return (
    <Card {...heading} bodyClassName="flex flex-col gap-6">
      <ul className="flex flex-col gap-1 text-sm empty:hidden">
        {wfa.kind === 'score' ? (
          <ZScoreLine
            text={fmt(S.growth.zScore, { z: wfa.z.toFixed(2) })}
            band={wfa.nutrition}
            label={growthBandLabel(wfa.nutrition)}
          />
        ) : wfa.kind === 'unavailable' ? (
          <li className="text-muted">{S.growth.zScoreUnavailable}</li>
        ) : null}
        {hfa.kind === 'score' ? (
          <ZScoreLine
            text={fmt(S.growth.zScoreHeight, { z: hfa.z.toFixed(2) })}
            band={hfa.stunting}
            label={growthBandLabel(hfa.stunting)}
          />
        ) : hfa.kind === 'unavailable' ? (
          <li className="text-muted">{S.growth.zScoreHeightUnavailable}</li>
        ) : null}
        {wfl.kind === 'score' ? (
          <ZScoreLine
            text={fmt(S.growth.zScoreWeightLength, { z: wfl.z.toFixed(2) })}
            band={wfl.nutrition}
            label={growthBandLabel(wfl.nutrition)}
          />
        ) : wfl.kind === 'unavailable' ? (
          <li className="text-muted">{S.growth.zScoreWeightLengthUnavailable}</li>
        ) : null}
        {bfa.kind === 'score' ? (
          <ZScoreLine
            text={fmt(S.growth.zScoreBmi, { z: bfa.z.toFixed(2) })}
            band={bfa.nutrition}
            label={growthBmiBandLabel(bfa.nutrition)}
          />
        ) : bfa.kind === 'unavailable' ? (
          <li className="text-muted">{S.growth.zScoreBmiUnavailable}</li>
        ) : null}
        {hcfa.kind === 'score' ? (
          <ZScoreLine
            text={fmt(S.growth.zScoreHeadCirc, { z: hcfa.z.toFixed(2) })}
            band={hcfa.band}
            label={growthHeadCircBandLabel(hcfa.band)}
          />
        ) : hcfa.kind === 'unavailable' ? (
          <li className="text-muted">{S.growth.zScoreHeadCircUnavailable}</li>
        ) : null}
      </ul>
      <div className="grid gap-x-6 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
        {series.map((s) => {
          const labels = dateAxisLabels(s.points.map((p) => p.date))
          if (isBloodPressureSeries(s)) {
            const points = s.points.map((p, i) => ({
              label: labels[i],
              x: p.x,
              systolic: p.systolic,
              diastolic: p.diastolic,
            }))
            return (
              <BloodPressureTrendChart
                key="blood-pressure"
                title={S.pregnancy.chartBloodPressure}
                unit={s.unit}
                points={points}
                systolicBand={referenceBandFor('ta-systolique', bandCtx)}
                diastolicBand={referenceBandFor('ta-diastolique', bandCtx)}
              />
            )
          }
          const points: TrendPoint[] = s.points.map((p, i) => ({
            label: labels[i],
            value: p.value,
            x: p.x,
          }))
          const sex = patient.gender === 'male' || patient.gender === 'female' ? patient.gender : null
          const birthDate = patient.birthDate
          const showWhoWeight =
            s.conceptCode === WEIGHT_CONCEPT_CODE && sex != null && birthDate != null && pediatricNoBands
          const showWhoHeight =
            s.conceptCode === HEIGHT_CONCEPT_CODE && sex != null && birthDate != null && pediatricNoBands
          const showWhoBmi =
            s.conceptCode === BMI_CONCEPT_CODE && sex != null && birthDate != null && pediatricNoBands
          const showWhoHeadCirc =
            s.conceptCode === HEAD_CIRCUMFERENCE_CONCEPT_CODE &&
            sex != null &&
            birthDate != null &&
            pediatricNoBands
          const wflCurvesSource =
            showWhoWeight && sex && lengthByDate
              ? weightForLengthReferenceCurves(
                  s.points.map((p) => ({ date: p.date, x: p.x })),
                  lengthByDate,
                  sex,
                )
              : undefined
          const whoCurvesSource =
            wflCurvesSource && wflCurvesSource.length > 0
              ? wflCurvesSource
              : showWhoHeadCirc && birthDate && sex
                ? headCircumferenceForAgeReferenceCurves(
                    birthDate,
                    s.points.map((p) => ({ date: p.date, x: p.x })),
                    sex,
                  )
                : showWhoBmi && birthDate && sex
                  ? bmiForAgeReferenceCurves(
                      birthDate,
                      s.points.map((p) => ({ date: p.date, x: p.x })),
                      sex,
                    )
                  : showWhoWeight && birthDate && sex
                    ? weightForAgeReferenceCurves(
                        birthDate,
                        s.points.map((p) => ({ date: p.date, x: p.x })),
                        sex,
                      )
                    : showWhoHeight && birthDate && sex
                      ? heightForAgeReferenceCurves(
                          birthDate,
                          s.points.map((p) => ({ date: p.date, x: p.x })),
                          sex,
                        )
                      : undefined
          const referenceCurves = whoCurvesSource?.map((c) => ({
            z: c.z,
            // Reference curves draw no x label of their own; the series' labels are the axis.
            points: c.points.map((p) => ({
              label: '',
              value: p.value,
              x: p.x,
            })),
          }))
          return (
            <TrendChart
              key={s.conceptCode}
              title={s.label}
              unit={s.unit}
              points={points}
              band={
                showWhoWeight || showWhoHeight || showWhoBmi || showWhoHeadCirc
                  ? undefined
                  : referenceBandFor(s.conceptCode, bandCtx)
              }
              minSpan={minAxisSpanFor(
                s.conceptCode,
                s.points.map((p) => p.value),
              )}
              referenceCurves={referenceCurves}
            />
          )
        })}
      </div>
    </Card>
  )
}
