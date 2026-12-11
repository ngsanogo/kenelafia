import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'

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

/** Malaria form — adjunct program (FR labels). */
export const MALARIA_FORM: FormDefinition = {
  code: 'malaria',
  version: '0.1.0-draft',
  title: 'Consultation malaria',
  items: [
    group('g-palu', 'Dépistage et traitement', [
      f('palu-prophylaxie'),
      f('palu-traitement-donne'),
      f('palu-tdr', { required: true }),
      f('palu-risque'),
      f('palu-severite', {
        enableWhen:
          "$reponse['palu-tdr'] === 'POSITIF' || $reponse['palu-tdr'] === 'PF' || $reponse['palu-tdr'] === 'PV' || $reponse['palu-tdr'] === 'MIXTE'",
      }),
      f('palu-grossesse-en-cours'),
      f('palu-date-traitement', { enableWhen: "$reponse['palu-traitement-donne'] === 'OUI'" }),
      f('palu-notes', { widget: 'textarea' }),
    ]),
  ],
}
