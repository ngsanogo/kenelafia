import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import { BMI_EXPRESSION } from './derivationExpressions'

const f = (code: string, over: Partial<FormItem> = {}): FormItem => ({
  linkId: code,
  type: 'field',
  conceptCode: code,
  ...over,
})

export const VITALS_FORM: FormDefinition = {
  code: 'vitals',
  version: '1.0.0',
  title: 'Constantes vitales',
  items: [
    {
      linkId: 'g-vitals',
      type: 'group',
      text: 'Mesures',
      items: [
        f('poids', { required: true, graphable: true }),
        f('taille', { prefillFromPrevious: true }),
        f('imc', {
          readOnly: true,
          calculatedExpression: BMI_EXPRESSION,
        }),
        f('ta-systolique', { required: true, graphable: true }),
        f('ta-diastolique', { required: true, graphable: true }),
        f('frequence-cardiaque', { graphable: true }),
        f('frequence-respiratoire'),
        f('temperature', { graphable: true }),
        f('spo2'),
        f('douleur-evas'),
      ],
    },
  ],
}
