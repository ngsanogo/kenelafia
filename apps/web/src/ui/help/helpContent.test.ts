import { describe, expect, it } from 'vitest'
import { S } from '@/i18n'
import { HELP_TOPICS, helpRoleLabel, resolveHelp } from './helpContent'

describe('helpContent', () => {
  it('resolves a topic to its i18n title, role labels and body', () => {
    const help = resolveHelp('patients')
    expect(help.title).toBe(S.help.topics.patients.title)
    expect(help.body).toEqual(S.help.topics.patients.body)
    // Roles are resolved to their labels, in the order the registry declares them.
    expect(help.roles).toEqual(['Médecin', 'Infirmier(ère)', 'Sage-femme', 'Secrétaire médicale'])
  })

  it('every registered topic has non-empty i18n content — no hollow help entry', () => {
    for (const key of Object.keys(HELP_TOPICS) as (keyof typeof HELP_TOPICS)[]) {
      const help = resolveHelp(key)
      expect(help.title.length).toBeGreaterThan(0)
      expect(help.roles.length).toBeGreaterThan(0)
      expect(help.body.length).toBeGreaterThan(0)
      expect(help.body.every((p) => p.length > 0)).toBe(true)
    }
  })

  it('declares roles before content — every declared role resolves to a label', () => {
    // A role the registry names but the catalogue does not translate would render "undefined".
    for (const { roles } of Object.values(HELP_TOPICS)) {
      for (const role of roles) {
        // `roleLabel` falls back to the raw code: a label equal to the code was never translated.
        expect(helpRoleLabel(role)).not.toBe(role)
        expect(helpRoleLabel(role).length).toBeGreaterThan(0)
      }
    }
  })
})
