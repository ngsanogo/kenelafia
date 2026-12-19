import type { ConceptDef, ValueSetDef } from './types'

export const GENERAL_CONCEPTS: ConceptDef[] = [
  {
    code: 'motif-consultation',
    frLabel: 'Motif de consultation',
    frLabelShort: 'Motif',
    valueType: 'string',
    section: 'Anamnèse',
  },
  {
    code: 'histoire-maladie',
    frLabel: 'Histoire de la maladie',
    frLabelShort: 'HDM',
    valueType: 'string',
    section: 'Anamnèse',
  },
  {
    code: 'antecedents-medicaux',
    frLabel: 'Antécédents médicaux — précisions',
    frLabelShort: 'ATCD méd. (précisions)',
    valueType: 'string',
    section: 'Anamnèse',
  },
  {
    code: 'antecedents-chirurgicaux',
    frLabel: 'Antécédents chirurgicaux — précisions',
    frLabelShort: 'ATCD chir. (précisions)',
    valueType: 'string',
    section: 'Anamnèse',
  },
  {
    code: 'allergies-connues',
    frLabel: 'Allergies connues',
    frLabelShort: 'Allergies',
    valueType: 'string',
    section: 'Anamnèse',
  },
  {
    code: 'traitements-en-cours',
    frLabel: 'Traitements en cours',
    frLabelShort: 'Traitements',
    valueType: 'string',
    section: 'Anamnèse',
  },
  {
    code: 'examen-clinique',
    frLabel: 'Examen clinique',
    frLabelShort: 'Examen',
    valueType: 'string',
    section: 'Examen',
  },
  {
    code: 'diagnostic-principal',
    frLabel: 'Précisions sur le diagnostic',
    frLabelShort: 'Précisions diag.',
    valueType: 'string',
    section: 'Conclusion',
    isNarrativeDiagnosis: true,
  },
  {
    code: 'diagnostic-secondaire',
    frLabel: 'Diagnostic(s) associé(s)',
    frLabelShort: 'Diag. assoc.',
    valueType: 'string',
    section: 'Conclusion',
    isNarrativeDiagnosis: true,
  },
  {
    code: 'niveau-urgence',
    frLabel: 'Niveau d’urgence',
    frLabelShort: 'Urgence',
    valueType: 'code',
    section: 'Conclusion',
    answerSet: 'VS_URGENCE',
  },
  {
    code: 'conduite-a-tenir',
    frLabel: 'Conduite à tenir / prescription',
    frLabelShort: 'CAT',
    valueType: 'string',
    section: 'Conclusion',
  },
  {
    code: 'reference-specialiste',
    frLabel: 'Référence vers spécialiste',
    frLabelShort: 'Référence',
    valueType: 'boolean',
    section: 'Conclusion',
  },
  {
    code: 'date-prochain-rdv',
    frLabel: 'Date du prochain rendez-vous',
    frLabelShort: 'Prochain RDV',
    valueType: 'dateTime',
    section: 'Conclusion',
  },
]

export const GENERAL_VALUE_SETS: ValueSetDef[] = [
  {
    id: 'VS_URGENCE',
    frLabel: 'Niveau d’urgence',
    answers: [
      { code: 'ROUTINE', frLabel: 'Routine' },
      { code: 'PRIORITAIRE', frLabel: 'Prioritaire' },
      { code: 'URGENT', frLabel: 'Urgent' },
      { code: 'VITALE', frLabel: 'Urgence vitale' },
    ],
  },
]
