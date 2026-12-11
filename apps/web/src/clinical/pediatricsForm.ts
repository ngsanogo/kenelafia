import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'
import { BMI_EXPRESSION } from './derivationExpressions'

const f = (code: string, over: Partial<FormItem> = {}): FormItem => ({
  linkId: code,
  type: 'field',
  conceptCode: code,
  ...over,
})

export const PEDIATRICS_FORM: FormDefinition = {
  code: 'pediatrics',
  version: '1.3.0',
  title: 'Consultation pédiatrique',
  items: [
    {
      linkId: 'g-anamnese',
      type: 'group',
      text: 'Anamnèse',
      items: [
        f('motif-consultation', { required: true }),
        f('histoire-maladie'),
        f('atcd-medicaux-codes', { prefillFromPrevious: true }),
        f('atcd-familiaux-codes', { prefillFromPrevious: true }),
        f('allergies-connues', { prefillFromPrevious: true }),
        f('statut-vaccinal', { prefillFromPrevious: true }),
      ],
    },
    {
      linkId: 'g-croissance',
      type: 'group',
      text: 'Croissance & constantes',
      items: [
        f('poids', { required: true, graphable: true }),
        f('taille', { prefillFromPrevious: true, graphable: true }),
        f('imc', {
          readOnly: true,
          calculatedExpression: BMI_EXPRESSION,
        }),
        f('perimetre-cranien', { graphable: true }),
        f('courbe-croissance'),
        f('temperature'),
        f('frequence-cardiaque'),
        f('frequence-respiratoire'),
        f('spo2'),
      ],
    },
    { linkId: 'g-examen', type: 'group', text: 'Examen', items: [f('examen-clinique')] },
    {
      linkId: 'g-conclusion',
      type: 'group',
      text: 'Conclusion',
      items: [
        // Coded diagnosis leads and is REQUIRED — same rationale as the general form: only the code
        // reaches research. ⛔ §7 content to be clinically validated.
        f('diagnostic-general', { required: true }),
        f('diagnostic-principal'),
        f('niveau-urgence'),
        f('conduite-a-tenir', { widget: 'textarea' }),
        f('date-prochain-rdv'),
      ],
    },
  ],
}
