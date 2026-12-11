import type { ConceptDef, ValueSetDef } from './types'

/**
 * Coded medical / surgical / family history — primary-care starter taxonomy.
 * §7 STOP POINT. Reference data only — NOT clinically validated. Complements free-text fields;
 * see `docs/clinical-content-to-validate.md` §4.
 *
 * Each list is in alphabetical order of its French label: a clinician ticking a checklist finds an
 * item where the alphabet puts it, and an item added later has one obvious place.
 */

export const VS_ATCD_MEDICAUX = 'VS_ATCD_MEDICAUX'
const VS_ATCD_CHIRURGICAUX = 'VS_ATCD_CHIRURGICAUX'
const VS_ATCD_FAMILIAUX = 'VS_ATCD_FAMILIAUX'
const VS_HABITUS = 'VS_HABITUS'

export const HISTORY_VALUE_SETS: ValueSetDef[] = [
  {
    id: VS_ATCD_MEDICAUX,
    frLabel: 'Antécédents médicaux codés',
    answers: [
      { code: 'ANEMIE_CHRONIQUE', frLabel: 'Anémie chronique' },
      { code: 'CANCER', frLabel: 'Antécédent néoplasique' },
      { code: 'ASTHME', frLabel: 'Asthme' },
      { code: 'CARDIOPATHIE', frLabel: 'Cardiopathie' },
      { code: 'DIABETE', frLabel: 'Diabète' },
      { code: 'DREPANOCYTOSE', frLabel: 'Drépanocytose (SS/SC)' },
      { code: 'EPILEPSIE', frLabel: 'Épilepsie' },
      { code: 'HTA_CHRONIQUE', frLabel: 'HTA chronique' },
      { code: 'INSUFFISANCE_RENALE', frLabel: 'Insuffisance rénale chronique' },
      { code: 'TB', frLabel: 'Tuberculose' },
      { code: 'VIH', frLabel: 'VIH connu' },
    ],
  },
  {
    id: VS_ATCD_CHIRURGICAUX,
    frLabel: 'Antécédents chirurgicaux codés',
    answers: [
      { code: 'APPENDICECTOMIE', frLabel: 'Appendicectomie' },
      { code: 'CESARIENNE_ANT', frLabel: 'Césarienne antérieure', offeredTo: { sex: 'female' } },
      { code: 'CHIR_PELVIENNE', frLabel: 'Chirurgie pelvienne' },
      { code: 'HERNIE', frLabel: 'Hernie opérée' },
      { code: 'LAPAROTOMIE', frLabel: 'Laparotomie antérieure' },
      { code: 'MYOMECTOMIE', frLabel: 'Myomectomie', offeredTo: { sex: 'female' } },
    ],
  },
  {
    id: VS_ATCD_FAMILIAUX,
    frLabel: 'Antécédents familiaux codés',
    answers: [
      { code: 'CARDIOPATHIE_FAM', frLabel: 'Cardiopathie familiale' },
      { code: 'DIABETE_FAM', frLabel: 'Diabète familial' },
      { code: 'DREPANOCYTOSE_FAM', frLabel: 'Drépanocytose familiale' },
      { code: 'EPILEPSIE_FAM', frLabel: 'Épilepsie familiale' },
      { code: 'GEMELLITE_FAM', frLabel: 'Gémellité familiale' },
      { code: 'HTA_FAM', frLabel: 'HTA familiale' },
    ],
  },
  {
    id: VS_HABITUS,
    frLabel: 'Habitus / facteurs de mode de vie',
    answers: [
      { code: 'ALCOOL', frLabel: 'Consommation d’alcool' },
      { code: 'PROFESSION_RISQUE', frLabel: 'Profession à risque' },
      { code: 'TABAC', frLabel: 'Tabagisme actif' },
    ],
  },
]

export const HISTORY_CONCEPTS: ConceptDef[] = [
  {
    code: 'atcd-medicaux-codes',
    frLabel: 'Antécédents médicaux (codés)',
    frLabelShort: 'ATCD méd. codés',
    valueType: 'code',
    section: 'Anamnèse',
    answerSet: VS_ATCD_MEDICAUX,
    multiSelect: true,
    isHistory: true,
    historyFamily: 'medical',
    source: 'docs/clinical-content-to-validate.md §4',
  },
  {
    code: 'atcd-chirurgicaux-codes',
    frLabel: 'Antécédents chirurgicaux (codés)',
    frLabelShort: 'ATCD chir. codés',
    valueType: 'code',
    section: 'Anamnèse',
    answerSet: VS_ATCD_CHIRURGICAUX,
    multiSelect: true,
    isHistory: true,
    historyFamily: 'surgical',
    source: 'docs/clinical-content-to-validate.md §4',
  },
  {
    code: 'atcd-familiaux-codes',
    frLabel: 'Antécédents familiaux (codés)',
    frLabelShort: 'ATCD fam. codés',
    valueType: 'code',
    section: 'Anamnèse',
    answerSet: VS_ATCD_FAMILIAUX,
    multiSelect: true,
    isHistory: true,
    historyFamily: 'family',
    source: 'docs/clinical-content-to-validate.md §4',
  },
  {
    code: 'habitus-codes',
    frLabel: 'Habitus / mode de vie (codés)',
    frLabelShort: 'Habitus',
    valueType: 'code',
    section: 'Anamnèse',
    answerSet: VS_HABITUS,
    multiSelect: true,
    isHistory: true,
    historyFamily: 'habitus',
    source: 'CdC EX-ATCD-04',
  },
]
