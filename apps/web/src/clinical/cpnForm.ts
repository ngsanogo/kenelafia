import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import { BMI_EXPRESSION } from './derivationExpressions'

/**
 * Real CPN form (Prenatal Consultation) — embedded DATA, "new program = this JSON".
 * Each field points to a concept CODE (the Observation's identity); conditions and calculations target
 * the `linkId` (= local code here). ⚠️ Content "TO BE VALIDATED BY A CLINICIAN".
 */

const f = (code: string, over: Partial<FormItem> = {}): FormItem => ({
  linkId: code,
  type: 'field',
  conceptCode: code,
  ...over,
})

const group = (linkId: string, text: string, items: FormItem[]): FormItem => ({
  linkId,
  type: 'group',
  text,
  items,
})

const VISIT_DATE = '$encounter.periodStart'

export const CPN_FORM: FormDefinition = {
  code: 'cpn',
  // A version is IMMUTABLE once a response references it: editing the items under an old version
  // would make that version mean two things, and `saveFilledForm` refuses it. Responses already
  // stored under an old version keep their own frozen copy and are unaffected.
  version: '0.6.0-draft',
  title: 'Consultation prénatale (CPN)',
  items: [
    // Previous visits, side by side, at the TOP of the form: antenatal follow-up is read as a
    // trend — weight, blood pressure, fundal height — and the decision is taken WHILE entering,
    // not in a separate screen afterwards. Empty group on purpose: the host supplies the panel,
    // and a form rendered without one (print, a programme with no pregnancy in
    // context) simply shows nothing here.
    { linkId: 'g-flowsheet', type: 'group', longitudinal: true, items: [] },
    group('g-identite', 'Identification & antécédents', [
      f('type-consultation'),
      f('gestite', { prefillFromPrevious: true }),
      f('parite', { prefillFromPrevious: true }),
      f('avortements', { prefillFromPrevious: true }),
      f('mort-nes', { prefillFromPrevious: true }),
      f('enfants-vivants', { prefillFromPrevious: true }),
      f('grossesses-terme', { prefillFromPrevious: true }),
      f('grossesses-prematurees', { prefillFromPrevious: true }),
      f('antecedent-cesarienne', { prefillFromPrevious: true }),
      f('antecedent-mode-accouchement', { prefillFromPrevious: true }),
      f('antecedent-issue-grossesse', { prefillFromPrevious: true }),
      f('facteurs-risque', { prefillFromPrevious: true }),
      f('atcd-medicaux-codes', { prefillFromPrevious: true }),
      f('atcd-chirurgicaux-codes', { prefillFromPrevious: true }),
      f('atcd-familiaux-codes', { prefillFromPrevious: true }),
      f('antecedents-notables', { prefillFromPrevious: true }),
    ]),
    group('g-pregnancy', 'Grossesse actuelle', [
      f('age-gestationnel-sa', {
        readOnly: true,
        calculatedExpression: `$fn.gestationalAgeWeeks($pregnancy.lmp, ${VISIT_DATE})`,
      }),
      f('age-gestationnel-jours', {
        readOnly: true,
        calculatedExpression: `$fn.gestationalAgeDays($pregnancy.lmp, ${VISIT_DATE})`,
      }),
      f('dpa', { readOnly: true, calculatedExpression: '$pregnancy.edd' }),
      f('nombre-foetus'),
    ]),
    group('g-general', 'Examen général', [
      f('poids', { required: true, graphable: true }),
      f('taille', { prefillFromPrevious: true }),
      f('imc', {
        readOnly: true,
        calculatedExpression: BMI_EXPRESSION,
      }),
      f('ta-systolique', { required: true, graphable: true }),
      f('ta-diastolique', { required: true, graphable: true }),
      f('temperature'),
      f('pouls'),
      f('oedemes'),
      f('paleur-conjonctivale'),
    ]),
    group('g-obstetrical', 'Examen obstétrical', [
      f('hauteur-uterine', {
        graphable: true,
        enableWhen: "$reponse['age-gestationnel-sa'] >= 12",
      }),
      f('presentation-foetale'),
      f('bruits-coeur-foetal', { enableWhen: "$reponse['age-gestationnel-sa'] >= 12" }),
      f('frequence-cardiaque-foetale', {
        graphable: true,
        enableWhen: "$reponse['bruits-coeur-foetal'] === 'PRESENTS'",
      }),
      f('mouvements-actifs-foetaux', { enableWhen: "$reponse['age-gestationnel-sa'] >= 20" }),
    ]),
    group('g-biologie', 'Bandelette urinaire & biologie', [
      f('proteinurie'),
      f('glycosurie'),
      f('taux-hemoglobine', { graphable: true }),
      // Attributes of the WOMAN, not of the visit: determined once, read back at every later one.
      // Marked `patient` so an unchanged value is no longer re-recorded as a fresh determination.
      // A CHANGED value is still written (correction, repeat electrophoresis).
      //
      // Only these three carry the scope for now. The obstetric-history counters above (gestité,
      // parité, …) are patient attributes too and manufacture the same duplicates, but they feed
      // risk scoring — moving them is a §7 clinical decision, not a modelling one.
      f('groupe-abo', { scope: 'patient' }),
      f('rhesus', { scope: 'patient' }),
      f('electrophorese-hb', { scope: 'patient' }),
      f('serologie-vih'),
      f('syphilis-rpr'),
      f('syphilis-tpha'),
      f('antigene-hbs'),
      f('glycemie-jeun'),
    ]),
    group('g-prevention', 'Prévention', [
      f('vat-dose', { prefillFromPrevious: true }),
      f('tpi-sp-dose', { prefillFromPrevious: true }),
      f('supplementation-fer-folates'),
      f('deparasitage'),
      f('moustiquaire-mild'),
    ]),
    group('g-conclusion', 'Conclusion', [
      f('signes-danger'),
      f('niveau-risque'),
      // REQUIRED: every ANC visit concludes on a code — `GROSSESSE-NORMALE` for an uneventful
      // follow-up, a specific condition otherwise, `AUTRE` as the way out. Optional would make
      // normal visits indistinguishable from unrecorded ones in any cohort.
      f('diagnostic-obstetrical', { required: true }),
      f('reference-evacuation'),
      f('date-prochaine-cpn'),
      f('conclusion-notes', { widget: 'textarea' }),
    ]),
  ],
}
