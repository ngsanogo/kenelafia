/** Universal vital signs — standard flowsheet layout. */
import type { ConceptDef } from './types'

export const VITALS_CONCEPTS: ConceptDef[] = [
  {
    code: 'frequence-cardiaque',
    frLabel: 'Fréquence cardiaque',
    frLabelShort: 'FC',
    valueType: 'integer',
    section: 'Constantes',
    unit: '/min',
    unitCode: '/min',
    coding: { loinc: '8867-4' },
  },
  {
    code: 'frequence-respiratoire',
    frLabel: 'Fréquence respiratoire',
    frLabelShort: 'FR',
    valueType: 'integer',
    section: 'Constantes',
    unit: '/min',
    unitCode: '/min',
    coding: { loinc: '9279-1' },
  },

  {
    code: 'spo2',
    frLabel: 'Saturation en oxygène (SpO₂)',
    frLabelShort: 'SpO₂',
    valueType: 'integer',
    section: 'Constantes',
    unit: '%',
    unitCode: '%',
    coding: { loinc: '59408-5' },
  },
  {
    code: 'douleur-evas',
    frLabel: 'Douleur (EVA 0–10)',
    frLabelShort: 'EVA',
    valueType: 'integer',
    section: 'Constantes',
    unit: '/10',
    unitCode: '{score}',
  },
]
