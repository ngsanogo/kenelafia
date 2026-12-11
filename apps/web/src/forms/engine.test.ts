import { describe, expect, it } from 'vitest'
import { evaluateForm, compileExpressions, answeredConcepts, type FormContext } from './engine'
import { validateFormDefinition } from './validate'
import type { FormDefinition } from '@kenelafia/domain/forms'
import { CPN_FORM } from '@/clinical/cpnForm'
import { VITALS_FORM } from '@/clinical/vitalsForm'
import { GENERAL_FORM } from '@/clinical/generalForm'
import { PEDIATRICS_FORM } from '@/clinical/pediatricsForm'
import { MALARIA_FORM } from '@/clinical/malariaForm'

const ctx: FormContext = {
  pregnancy: { lmp: '2026-01-01', edd: '2026-10-08' },
  encounter: { periodStart: '2026-04-01' },
  today: '2026-04-01',
}

describe('CPN_FORM — valid definition', () => {
  it('passes ingestion validation (concepts, cycles, references)', () => {
    expect(validateFormDefinition(CPN_FORM)).toEqual([])
  })
  it('every expression compiles', () => {
    expect(compileExpressions(CPN_FORM)).toEqual([])
  })
})

describe('evaluateForm — derived values & conditions', () => {
  it('computes gestational age, BMI and estimated due date', () => {
    const s = evaluateForm(CPN_FORM, { poids: 60, taille: 165 }, ctx)
    expect(s.values['age-gestationnel-sa']).toBe(12)
    expect(s.values.imc).toBe(22)
    expect(s.values.dpa).toBe('2026-10-08')
  })

  it('BMI stays empty — never NaN — until both weight and height are there', () => {
    // The CPN form once printed "NaN kg/m²" with the height prefilled and the weight not yet typed.
    expect(evaluateForm(CPN_FORM, { taille: 176 }, ctx).values.imc).toBeNull()
    expect(evaluateForm(CPN_FORM, { poids: 74 }, ctx).values.imc).toBeNull()
    expect(evaluateForm(CPN_FORM, { poids: 74, taille: 0 }, ctx).values.imc).toBeNull()
    // 74 / 1.76² = 23.89 → 23.9
    expect(evaluateForm(CPN_FORM, { poids: 74, taille: 176 }, ctx).values.imc).toBe(23.9)
  })

  it('a computed value that is not a finite number is no value', () => {
    const def: FormDefinition = {
      code: 'nan-probe',
      version: '1.0.0',
      title: 'probe',
      items: [
        { linkId: 'poids', type: 'field', conceptCode: 'poids' },
        {
          linkId: 'imc',
          type: 'field',
          conceptCode: 'imc',
          readOnly: true,
          calculatedExpression: "$reponse['poids'] / 0",
        },
      ],
    }
    expect(evaluateForm(def, { poids: 70 }, ctx).values.imc).toBeUndefined()
    expect(evaluateForm(def, {}, ctx).values.imc).toBeUndefined()
  })

  it('enableWhen on a derived value: fundal height appears from 12 weeks of gestation', () => {
    const late = evaluateForm(CPN_FORM, {}, ctx)
    expect(late.enabled['hauteur-uterine']).toBe(true)
    const early = evaluateForm(
      CPN_FORM,
      {},
      {
        ...ctx,
        encounter: { periodStart: '2026-02-01' }, // ~4 weeks of gestation
      },
    )
    expect(early.enabled['hauteur-uterine']).toBe(false)
  })

  it('conditional cascade: fetal heart rate appears only when heart sounds are present', () => {
    const withBcf = evaluateForm(CPN_FORM, { 'bruits-coeur-foetal': 'PRESENTS' }, ctx)
    expect(withBcf.enabled['frequence-cardiaque-foetale']).toBe(true)
    const withoutBcf = evaluateForm(CPN_FORM, { 'bruits-coeur-foetal': 'ABSENTS' }, ctx)
    expect(withoutBcf.enabled['frequence-cardiaque-foetale']).toBe(false)
  })

  it('validates the required fields that are enabled', () => {
    const s = evaluateForm(CPN_FORM, { poids: 60, taille: 165 }, ctx)
    expect(s.errors['ta-systolique']).toBeTruthy()
    expect(s.errors.poids).toBeUndefined()
  })

  it('collects the answered concepts (derived ones flagged)', () => {
    const s = evaluateForm(
      CPN_FORM,
      { poids: 60, taille: 165, 'ta-systolique': 120, 'ta-diastolique': 80 },
      ctx,
    )
    const answered = answeredConcepts(CPN_FORM, s)
    const poids = answered.find((a) => a.conceptCode === 'poids')
    const imc = answered.find((a) => a.conceptCode === 'imc')
    expect(poids).toMatchObject({ value: 60, derived: false })
    expect(imc).toMatchObject({ derived: true })
  })
})

describe('validateFormDefinition — rejects malformed definitions', () => {
  it('detects a cycle in enableWhen dependencies', () => {
    const cyclic: FormDefinition = {
      code: 'x',
      version: '1',
      title: 'x',
      items: [
        { linkId: 'a', type: 'field', conceptCode: 'poids', enableWhen: "$reponse['b'] > 0" },
        { linkId: 'b', type: 'field', conceptCode: 'taille', enableWhen: "$reponse['a'] > 0" },
      ],
    }
    const problems = validateFormDefinition(cyclic)
    expect(problems.some((p) => p.includes('Dependency cycle'))).toBe(true)
  })

  it('detects an unknown concept and a reference to a non-existent linkId', () => {
    const bad: FormDefinition = {
      code: 'x',
      version: '1',
      title: 'x',
      items: [
        { linkId: 'a', type: 'field', conceptCode: 'concept-bidon' },
        { linkId: 'b', type: 'field', conceptCode: 'poids', enableWhen: "$reponse['inexistant'] > 0" },
      ],
    }
    const problems = validateFormDefinition(bad)
    expect(problems.some((p) => p.includes('unknown concept'))).toBe(true)
    expect(problems.some((p) => p.includes('inexistant'))).toBe(true)
  })

  it('detects a duplicate linkId', () => {
    const dup: FormDefinition = {
      code: 'x',
      version: '1',
      title: 'x',
      items: [
        { linkId: 'a', type: 'field', conceptCode: 'poids' },
        { linkId: 'a', type: 'field', conceptCode: 'taille' },
      ],
    }
    expect(validateFormDefinition(dup).some((p) => p.includes('Duplicate'))).toBe(true)
  })
})

describe('validateFormDefinition — structure (closed world, CSP-safe)', () => {
  const base = { code: 'x', version: '1', title: 'x' }
  const bad = (items: unknown): string[] =>
    validateFormDefinition({ ...base, items } as unknown as FormDefinition)

  it('rejects an invalid item type', () => {
    expect(
      bad([{ linkId: 'a', type: 'widget', conceptCode: 'poids' }]).some((p) =>
        p.includes('invalid type'),
      ),
    ).toBe(true)
  })
  it('rejects an unknown widget', () => {
    expect(
      bad([{ linkId: 'a', type: 'field', conceptCode: 'poids', widget: 'slider' }]).some((p) =>
        p.includes('invalid widget'),
      ),
    ).toBe(true)
  })
  it('rejects an unknown key', () => {
    expect(
      bad([{ linkId: 'a', type: 'field', conceptCode: 'poids', couleur: 'rouge' }]).some((p) =>
        p.includes('unknown key'),
      ),
    ).toBe(true)
  })
  it('rejects an unknown scope', () => {
    expect(
      bad([{ linkId: 'a', type: 'field', conceptCode: 'poids', scope: 'encounter' }]).some((p) =>
        p.includes('invalid scope'),
      ),
    ).toBe(true)
  })
  it('rejects scope on a group — sections carry no value, so it would be ignored', () => {
    expect(
      bad([
        {
          linkId: 'g',
          type: 'group',
          scope: 'patient',
          items: [{ linkId: 'a', type: 'field', conceptCode: 'poids' }],
        },
      ]).some((p) => p.includes('group cannot carry scope')),
    ).toBe(true)
  })
  it('rejects scope "patient" without a concept — there would be nothing to look up', () => {
    expect(
      bad([
        { linkId: 'a', type: 'field', calculatedExpression: '1', readOnly: true, scope: 'patient' },
      ]).some((p) => p.includes('requires a conceptCode')),
    ).toBe(true)
  })
  it('rejects a wrongly typed enableWhen', () => {
    expect(
      bad([{ linkId: 'a', type: 'field', conceptCode: 'poids', enableWhen: 123 }]).some((p) =>
        p.includes('enableWhen'),
      ),
    ).toBe(true)
  })
  it('rejects an empty group', () => {
    expect(
      bad([{ linkId: 'g', type: 'group', items: [] }]).some((p) => p.includes('group must contain')),
    ).toBe(true)
  })
  it('rejects a field with neither a concept nor a calculation', () => {
    expect(
      bad([{ linkId: 'a', type: 'field' }]).some((p) =>
        p.includes('must have conceptCode or calculatedExpression'),
      ),
    ).toBe(true)
  })
  it('rejects enableWhen at group level (it would otherwise be silently ignored)', () => {
    const items = [
      {
        linkId: 'g',
        type: 'group',
        enableWhen: "$reponse['a'] > 0",
        items: [{ linkId: 'a', type: 'field', conceptCode: 'poids' }],
      },
    ]
    expect(bad(items).some((p) => p.includes('enableWhen'))).toBe(true)
  })
  it('rejects a widget incompatible with the datatype (select on quantity)', () => {
    expect(
      bad([{ linkId: 'a', type: 'field', conceptCode: 'poids', widget: 'select' }]).some((p) =>
        p.includes('incompatible'),
      ),
    ).toBe(true)
  })
  it('accepts a compatible widget override (textarea on string)', () => {
    expect(
      bad([{ linkId: 'a', type: 'field', conceptCode: 'antecedents-notables', widget: 'textarea' }]),
    ).toEqual([])
  })
})

describe('Program forms — validation', () => {
  for (const [name, form] of [
    ['VITALS', VITALS_FORM],
    ['GENERAL', GENERAL_FORM],
    ['PEDIATRIE', PEDIATRICS_FORM],
    ['MALARIA', MALARIA_FORM],
  ] as const) {
    it(`${name} passes validation`, () => {
      expect(validateFormDefinition(form)).toEqual([])
    })
    it(`${name} compiles its expressions`, () => {
      expect(compileExpressions(form)).toEqual([])
    })
  }
})
