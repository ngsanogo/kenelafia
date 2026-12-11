import type { ConceptDef, ValueSetDef } from './types'

export const PEDIATRIE_CONCEPTS: ConceptDef[] = [
  {
    code: 'statut-vaccinal',
    frLabel: 'Statut vaccinal (PEV)',
    frLabelShort: 'Vaccins',
    valueType: 'string',
    section: 'Prévention',
  },
  {
    code: 'perimetre-cranien',
    frLabel: 'Périmètre crânien',
    frLabelShort: 'PC',
    valueType: 'quantity',
    section: 'Croissance',
    unit: 'cm',
    unitCode: 'cm',
    coding: { loinc: '9843-4' },
  },
  {
    code: 'courbe-croissance',
    frLabel: 'Commentaire courbe de croissance',
    frLabelShort: 'Courbe',
    valueType: 'string',
    section: 'Croissance',
  },
]

export const PEDIATRIE_VALUE_SETS: ValueSetDef[] = []
