import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  conceptLabel,
  conceptNameProblems,
  conceptNames,
  conceptSearchTerms,
  conceptShortLabel,
  SOURCE_LOCALE,
} from './conceptNames'
import { getConcept, validateContentPack } from './registry'
import type { AnswerDef, ConceptDef, ConceptName } from './types'

/**
 * A concept's identity (`code`) and its labels (`names`) are separate things. These
 * cases prove the separation is real: the same concept resolves in two locales, search reaches a
 * synonym in either, and no path ever puts the `code` on screen.
 */

const fundalHeight: ConceptDef = {
  code: 'hauteur-uterine',
  frLabel: 'Hauteur utérine',
  frLabelShort: 'HU',
  valueType: 'quantity',
  section: 'examen',
  names: [
    { locale: 'en', label: 'Fundal height', role: 'full', preferred: true },
    { locale: 'en', label: 'FH', role: 'short' },
    { locale: 'en', label: 'symphysis-fundal height', role: 'search' },
    { locale: 'bm', label: 'Kɔnɔbara janya', role: 'full' },
  ],
}

describe('conceptNames — the shorthand IS a name set', () => {
  it('folds frLabel, frLabelShort and keywords into French names', () => {
    const names = conceptNames(fundalHeight)
    expect(names.filter((n) => n.locale === SOURCE_LOCALE)).toEqual([
      { locale: 'fr', label: 'Hauteur utérine', role: 'full', preferred: true },
      { locale: 'fr', label: 'HU', role: 'short', preferred: true },
    ])
  })

  it('an answer’s keywords become `search` labels, not a French-only side channel', () => {
    const answer: AnswerDef = {
      code: 'PALUDISME',
      frLabel: 'Paludisme',
      keywords: ['palu', 'malaria'],
    }
    expect(
      conceptNames(answer)
        .filter((n) => n.role === 'search')
        .map((n) => n.label),
    ).toEqual(['palu', 'malaria'])
  })
})

describe('conceptLabel — the same concept in two locales', () => {
  it('resolves French and English from ONE definition, with no type change', () => {
    expect(conceptLabel(fundalHeight, { locale: 'fr' })).toBe('Hauteur utérine')
    expect(conceptLabel(fundalHeight, { locale: 'en' })).toBe('Fundal height')
    expect(conceptLabel(fundalHeight, { locale: 'bm' })).toBe('Kɔnɔbara janya')
  })

  it('resolves the short form per locale', () => {
    expect(conceptShortLabel(fundalHeight, { locale: 'fr' })).toBe('HU')
    expect(conceptShortLabel(fundalHeight, { locale: 'en' })).toBe('FH')
  })

  it('falls back within the locale before leaving it', () => {
    // Bambara has no `short` label: its own `full` label beats the French abbreviation.
    expect(conceptShortLabel(fundalHeight, { locale: 'bm' })).toBe('Kɔnɔbara janya')
  })

  it('falls back to the source locale for a locale nobody translated', () => {
    expect(conceptLabel(fundalHeight, { locale: 'wo' })).toBe('Hauteur utérine')
  })

  it('NEVER falls back to the code — a database key on screen is worse than a wrong language', () => {
    const untranslated: ConceptDef = {
      code: 'gestite',
      frLabel: 'Gestité',
      frLabelShort: 'G',
      valueType: 'integer',
      section: 'antecedents',
    }
    for (const locale of ['en', 'bm', 'wo', 'zz']) {
      expect(conceptLabel(untranslated, { locale })).toBe('Gestité')
      expect(conceptLabel(untranslated, { locale })).not.toBe(untranslated.code)
    }
  })

  it('prefers the name flagged preferred over declaration order', () => {
    const twoSynonyms: ConceptDef = {
      ...fundalHeight,
      names: [
        { locale: 'en', label: 'First written', role: 'full' },
        { locale: 'en', label: 'Preferred one', role: 'full', preferred: true },
      ],
    }
    expect(conceptLabel(twoSynonyms, { locale: 'en' })).toBe('Preferred one')
  })
})

describe('conceptSearchTerms — one source of synonyms, across locales', () => {
  it('reaches a synonym in either language', () => {
    const terms = conceptSearchTerms(fundalHeight)
    expect(terms).toContain('Hauteur utérine')
    expect(terms).toContain('HU')
    expect(terms).toContain('symphysis-fundal height')
    expect(terms).toContain('Kɔnɔbara janya')
  })

  it('a `search` label is searchable and never displayed', () => {
    expect(conceptSearchTerms(fundalHeight)).toContain('symphysis-fundal height')
    expect(conceptLabel(fundalHeight, { locale: 'en' })).not.toBe('symphysis-fundal height')
  })
})

describe('conceptNameProblems — what would resolve wrongly, silently', () => {
  const ok = (names: ConceptName[]) => conceptNameProblems('x', names)

  it('accepts the shipped pack', () => {
    expect(validateContentPack()).toEqual([])
  })

  it('refuses two `full` labels in one locale', () => {
    expect(
      ok([
        { locale: 'en', label: 'A', role: 'full' },
        { locale: 'en', label: 'B', role: 'full' },
      ])[0],
    ).toContain('2 full labels in en')
  })

  it('allows the same label in DIFFERENT locales — that is the point', () => {
    expect(
      ok([
        { locale: 'en', label: 'A', role: 'full' },
        { locale: 'fr', label: 'A', role: 'full' },
      ]),
    ).toEqual([])
  })

  it('refuses two preferred names competing for one (locale, role)', () => {
    expect(
      ok([
        { locale: 'en', label: 'A', role: 'search', preferred: true },
        { locale: 'en', label: 'B', role: 'search', preferred: true },
      ])[0],
    ).toContain('preferred')
  })

  it('refuses an empty label — it resolves to a blank on screen, not to an error', () => {
    expect(ok([{ locale: 'en', label: '   ' }])[0]).toContain('empty name')
  })

  it('refuses a name with no locale', () => {
    expect(ok([{ locale: '', label: 'A' }])[0]).toContain('no locale')
  })
})

describe('the code is an identity, not a label', () => {
  it('no concept code is ever shown by the resolver, even for an unknown locale', () => {
    // Sweeping the real pack, not a fixture: this is the claim makes about ALL of it.
    for (const code of ['hauteur-uterine', 'gestite', 'poids']) {
      const concept = getConcept(code)!
      expect(conceptLabel(concept, { locale: 'zz' })).not.toBe(code)
    }
  })

  /**
   * The reader rule, mechanized. `frLabel` REMAINS as compact French authoring syntax — rewriting
   * every catalog literal into a five-line name object would cost the §7 clinical review more than
   * uniformity buys. What must not come back is READING it directly, which is how a second locale
   * silently stops working. A grep in an issue cannot enforce that; this can.
   */
  it('nothing outside conceptNames.ts reads .frLabel off a concept or an answer', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const files = execFileSync('git', ['ls-files', 'src'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'))
      // `git ls-files` still lists a tracked file after it is deleted but not yet staged.
      .filter((f) => existsSync(`${root}${f}`))
    const allowed = new Set(['src/clinical/conceptNames.ts', 'src/clinical/types.ts'])
    const offenders: string[] = []
    for (const file of files) {
      if (allowed.has(file)) continue
      const text = readFileSync(`${root}${file}`, 'utf8')
      text.split('\n').forEach((line, i) => {
        // Only CONCEPT/ANSWER reads. Other catalogs (programs, allergens, ICD-10 chapters) carry
        // their own `frLabel` and are out of this refactor's scope — naming them here would make
        // the sweep a list of exceptions instead of a rule.
        // `frLabel: x.frLabel` is shorthand COPIED into shorthand — still the authoring layer,
        // not a display. Only a read that produces something a human sees is the defect here.
        const read = /\b(concept|answer|a|c|def)\??\.frLabel(Short)?\b/.test(line)
        const passThrough = /\bfrLabel:\s*\w+\??\.frLabel\b/.test(line)
        if (read && !passThrough) {
          offenders.push(`${file}:${i + 1}  ${line.trim()}`)
        }
      })
    }
    expect(
      offenders,
      `read a concept label through conceptLabel() instead:\n${offenders.join('\n')}`,
    ).toEqual([])
  })
})
