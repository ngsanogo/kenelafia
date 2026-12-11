/** Malaria program pack. TO BE VALIDATED BY A CLINICIAN. */
import type { ConceptDef, ValueSetDef } from './types'

export const MALARIA_CONTENT_VERSION = '0.1.0-draft'

export const MALARIA_CONCEPTS: ConceptDef[] = [
  {
    code: 'palu-prophylaxie',
    frLabel: 'Prophylaxie antipaludéenne',
    frLabelShort: 'Prophylaxie',
    valueType: 'boolean',
    section: 'Paludisme',
  },
  {
    code: 'palu-traitement-donne',
    frLabel: 'Antipaludéen administré',
    frLabelShort: 'Traitement',
    valueType: 'code',
    section: 'Paludisme',
    answerSet: 'VS_OUI_NON_INCONNU',
  },
  {
    code: 'palu-tdr',
    frLabel: 'Test de diagnostic rapide (TDR) malaria',
    frLabelShort: 'TDR',
    valueType: 'code',
    section: 'Paludisme',
    answerSet: 'VS_TDR_PALU',
  },
  {
    code: 'palu-risque',
    frLabel: 'Niveau de risque palustre',
    frLabelShort: 'Risque',
    valueType: 'code',
    section: 'Paludisme',
    answerSet: 'VS_RISQUE_PALU',
  },
  {
    code: 'palu-severite',
    frLabel: 'Gravité du malaria',
    frLabelShort: 'Gravité',
    valueType: 'code',
    section: 'Paludisme',
    answerSet: 'VS_SEVERITE_PROBLEME',
  },
  {
    code: 'palu-grossesse-en-cours',
    frLabel: 'Patiente enceinte',
    frLabelShort: 'Enceinte',
    valueType: 'boolean',
    section: 'Paludisme',
  },
  {
    code: 'palu-date-traitement',
    frLabel: 'Date de début du traitement',
    frLabelShort: 'Début traitement',
    valueType: 'dateTime',
    section: 'Paludisme',
  },
  {
    code: 'palu-notes',
    frLabel: 'Observations / conduite à tenir',
    frLabelShort: 'Notes',
    valueType: 'string',
    section: 'Paludisme',
  },
]

export const MALARIA_VALUE_SETS: ValueSetDef[] = [
  {
    id: 'VS_OUI_NON_INCONNU',
    frLabel: 'Oui / Non / Inconnu',
    answers: [
      { code: 'OUI', frLabel: 'Oui' },
      { code: 'NON', frLabel: 'Non' },
      { code: 'INCONNU', frLabel: 'Inconnu' },
    ],
  },
  {
    id: 'VS_TDR_PALU',
    frLabel: 'Résultat TDR malaria',
    answers: [
      { code: 'NEGATIF', frLabel: 'Négatif' },
      { code: 'POSITIF', frLabel: 'Positif' },
      { code: 'PF', frLabel: 'Positif Plasmodium falciparum' },
      { code: 'PV', frLabel: 'Positif Plasmodium vivax' },
      { code: 'MIXTE', frLabel: 'Positif Pf + Pv' },
      { code: 'INDETERMINE', frLabel: 'Indéterminé' },
      { code: 'NON_FAIT', frLabel: 'Non fait' },
    ],
  },
  {
    id: 'VS_RISQUE_PALU',
    frLabel: 'Risque palustre',
    answers: [
      { code: 'AUCUN', frLabel: 'Aucun' },
      { code: 'FAIBLE', frLabel: 'Faible' },
      { code: 'ELEVE', frLabel: 'Élevé' },
    ],
  },
  {
    id: 'VS_SEVERITE_PROBLEME',
    frLabel: 'Gravité',
    answers: [
      { code: 'LEGER', frLabel: 'Léger' },
      { code: 'MODERE', frLabel: 'Modéré' },
      { code: 'SEVERE', frLabel: 'Sévère' },
      { code: 'FATAL', frLabel: 'Fatal' },
    ],
  },
]
