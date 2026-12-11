import { describe, expect, it } from 'vitest'
import { validateFormDefinition } from './validate'
import type { FormDefinition, FormItem } from '@kenelafia/domain/forms'

/** FormDefinition validation at ingestion: structure + semantics reject malformed packs. */

function form(items: FormItem[], over: Partial<FormDefinition> = {}): FormDefinition {
  return { code: 'test', version: '1.0.0', title: 'Test', items, ...over }
}
/** VALID field by default: derived (calculated + readOnly, needs no concept). */
function field(linkId: string, over: Partial<FormItem> = {}): FormItem {
  return { linkId, type: 'field', calculatedExpression: '1 + 1', readOnly: true, ...over }
}
const has = (problems: string[], substr: string) => problems.some((p) => p.includes(substr))

describe('validateFormDefinition — structure (step 0.4)', () => {
  it('accepts a well-formed definition (no problems)', () => {
    const def = form([{ linkId: 'section', type: 'group', text: 'Section', items: [field('imc')] }])
    expect(validateFormDefinition(def)).toEqual([])
  })

  it('rejects missing code/version/title', () => {
    const def = form([field('a')], { code: '', version: '', title: '' })
    const problems = validateFormDefinition(def)
    expect(has(problems, 'code missing')).toBe(true)
    expect(has(problems, 'version missing')).toBe(true)
    expect(has(problems, 'title missing')).toBe(true)
  })

  it('rejects an unknown key (closed world)', () => {
    const def = { ...form([field('a')]), extra: 42 } as unknown as FormDefinition
    expect(has(validateFormDefinition(def), 'unknown key "extra"')).toBe(true)
  })

  it('rejects a non-array items, and an unknown item key', () => {
    expect(
      has(
        validateFormDefinition({ ...form([]), items: 'nope' } as unknown as FormDefinition),
        'items must be an array',
      ),
    ).toBe(true)
    const badItem = form([{ ...field('a'), bogus: 1 } as unknown as FormItem])
    expect(has(validateFormDefinition(badItem), 'unknown key "bogus"')).toBe(true)
  })

  it('rejects an invalid item type', () => {
    const def = form([{ ...field('a'), type: 'section' } as unknown as FormItem])
    expect(has(validateFormDefinition(def), 'invalid type')).toBe(true)
  })

  it('rejects an empty group, or one carrying enableWhen / calculatedExpression', () => {
    expect(
      has(
        validateFormDefinition(form([{ linkId: 'g', type: 'group', items: [] }])),
        'a group must contain items',
      ),
    ).toBe(true)
    const gWhen = form([{ linkId: 'g', type: 'group', enableWhen: 'true', items: [field('a')] }])
    expect(has(validateFormDefinition(gWhen), 'cannot carry enableWhen')).toBe(true)
  })

  it('rejects a field with neither conceptCode nor calculatedExpression', () => {
    const def = form([{ linkId: 'orphan', type: 'field' }])
    expect(has(validateFormDefinition(def), 'must have conceptCode or calculatedExpression')).toBe(true)
  })
})

describe('validateFormDefinition — the longitudinal group', () => {
  it('accepts a longitudinal group with no items: its content is the flowsheet', () => {
    expect(
      validateFormDefinition(form([{ linkId: 'g-flow', type: 'group', longitudinal: true, items: [] }])),
    ).toEqual([])
  })

  it('STILL rejects an ordinary empty group — the exemption is for longitudinal groups only', () => {
    // Longitudinal exemption must not relax empty-group rejection for ordinary groups.
    const problems = validateFormDefinition(form([{ linkId: 'g-empty', type: 'group', items: [] }]))
    expect(has(problems, 'a group must contain items')).toBe(true)
  })

  it('rejects `longitudinal` on a field: it selects a rendering for a whole section', () => {
    const problems = validateFormDefinition(form([field('a', { longitudinal: true })]))
    expect(has(problems, 'only a group can be longitudinal')).toBe(true)
  })

  it('rejects a non-boolean longitudinal', () => {
    const def = form([
      { linkId: 'g', type: 'group', longitudinal: 'yes', items: [field('a')] } as unknown as FormItem,
    ])
    expect(has(validateFormDefinition(def), '"longitudinal" must be a boolean')).toBe(true)
  })
})

describe('validateFormDefinition — semantics (step 0.4)', () => {
  it('rejects a duplicate linkId', () => {
    const def = form([field('dup'), field('dup')])
    expect(has(validateFormDefinition(def), 'Duplicate linkId: dup')).toBe(true)
  })

  it('rejects a concept unknown to the registry', () => {
    const def = form([{ linkId: 'x', type: 'field', conceptCode: 'concept-inexistant-xyz' }])
    expect(has(validateFormDefinition(def), 'unknown concept')).toBe(true)
  })

  it('requires a calculated field to be readOnly', () => {
    const def = form([field('x', { readOnly: false })])
    expect(has(validateFormDefinition(def), 'must be readOnly')).toBe(true)
  })

  it('rejects a reference to a linkId that does not exist', () => {
    const def = form([field('x', { enableWhen: '$reponse.fantome == 1' })])
    expect(has(validateFormDefinition(def), 'references unknown linkId: fantome')).toBe(true)
  })

  it('rejects an expression with invalid syntax', () => {
    const def = form([field('x', { calculatedExpression: '1 +' })])
    expect(validateFormDefinition(def).some((p) => p.startsWith('x:'))).toBe(true)
  })

  it('DETECTS a dependency cycle (rather than silently falling back)', () => {
    const def = form([
      field('a', { calculatedExpression: '$reponse.b + 1' }),
      field('b', { calculatedExpression: '$reponse.a + 1' }),
    ])
    expect(has(validateFormDefinition(def), 'Dependency cycle')).toBe(true)
  })
})
