import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'

const f = (code: string, over: Partial<FormItem> = {}): FormItem => ({
  linkId: code,
  type: 'field',
  conceptCode: code,
  ...over,
})

export const GENERAL_FORM: FormDefinition = {
  code: 'general-medicine',
  version: '1.5.0',
  title: 'Consultation générale',
  items: [
    {
      linkId: 'g-anamnese',
      type: 'group',
      text: 'Anamnèse',
      items: [
        f('motif-consultation', { required: true }),
        f('histoire-maladie'),
        f('atcd-medicaux-codes', { prefillFromPrevious: true }),
        f('antecedents-medicaux', { prefillFromPrevious: true }),
        f('atcd-chirurgicaux-codes', { prefillFromPrevious: true }),
        f('antecedents-chirurgicaux', { prefillFromPrevious: true }),
        f('atcd-familiaux-codes', { prefillFromPrevious: true }),
        f('habitus-codes', { prefillFromPrevious: true }),
        f('allergies-connues', { prefillFromPrevious: true }),
        f('traitements-en-cours', { prefillFromPrevious: true }),
      ],
    },
    {
      linkId: 'g-vitals-ref',
      type: 'group',
      text: 'Constantes (si non saisies séparément)',
      items: [
        f('poids', { graphable: true }),
        f('taille', { prefillFromPrevious: true }),
        f('ta-systolique', { graphable: true }),
        f('ta-diastolique', { graphable: true }),
        f('temperature'),
        f('frequence-cardiaque'),
      ],
    },
    { linkId: 'g-examen', type: 'group', text: 'Examen', items: [f('examen-clinique')] },
    {
      linkId: 'g-examens-cabinet',
      type: 'group',
      text: 'Examens de cabinet',
      items: [
        f('vision-loin', { graphable: true }),
        f('vision-loin-od'),
        f('vision-loin-og'),
        f('vision-pres', { graphable: true }),
        f('ishihara'),
      ],
    },
    {
      linkId: 'g-conclusion',
      type: 'group',
      text: 'Conclusion',
      items: [
        // Required coded diagnosis survives research export; free text does not. §7 content to be clinically validated.
        f('diagnostic-general', { required: true }),
        f('diagnostic-principal'),
        f('diagnostic-secondaire'),
        f('niveau-urgence'),
        f('conduite-a-tenir', { widget: 'textarea' }),
        f('reference-specialiste'),
        f('date-prochain-rdv'),
      ],
    },
  ],
}
