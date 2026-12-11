import { useMemo } from 'react'
import { allDiagnosisAnswers } from '@/clinical/registry'
import { S } from '@/i18n'
import { CodedCriterionPicker } from './CodedCriterionPicker'

/**
 * Multi-select diagnosis picker for research cohort criteria — searchable over the FULL union of
 * obstetric + general diagnosis lists (SSOT `allDiagnosisAnswers`). Thin wrapper over the shared
 * {@link CodedCriterionPicker}; stored values are local answer codes (same as `diagnosisLocalCodes`
 * / cohort engine), with the coding pack's ICD-10 code, when there is one, as the trailing hint.
 */
export function DiagnosisCriterionPicker({
  selected,
  onChange,
}: {
  selected: Set<string>
  onChange: (next: Set<string>) => void
}) {
  const answers = useMemo(() => allDiagnosisAnswers(), [])
  return (
    <CodedCriterionPicker
      legend={S.cohort.diagnoses}
      placeholder={S.cohort.diagnosisSearchPlaceholder}
      suggestionsId="cohort-diagnosis-suggestions"
      suggestionsLabel={S.cohort.diagnosisSuggestions}
      hint={S.cohort.diagnosisPickerHint}
      removeLabel={S.cohort.diagnosisRemove}
      answers={answers}
      selected={selected}
      onChange={onChange}
      secondaryOf={(a) => a.icd10}
    />
  )
}
