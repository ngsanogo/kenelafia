import { describe, expect, it } from 'vitest'
import { evalExpr, expressionIdentifiers, ExprError, FN_REGISTRY, type Scope } from './expr'

const base: Scope = {
  $reponse: { poids: 60, taille: 165, presentation: 'SIEGE', dangers: ['FIEVRE', 'CONVULSIONS'] },
  $pregnancy: { lmp: '2026-01-01' },
  $today: '2026-04-01',
  $fn: FN_REGISTRY,
  $str: 'abc',
}

describe('evaluator — expected semantics', () => {
  it('arithmetic and comparison', () => {
    expect(evalExpr('$reponse.poids * 2 - 20', base)).toBe(100)
    expect(evalExpr('$reponse.poids >= 60 && $reponse.taille < 170', base)).toBe(true)
  })
  it('ternary and member access', () => {
    expect(evalExpr('$reponse.presentation === "SIEGE" ? "siège" : "autre"', base)).toBe('siège')
  })
  it('safe navigation over a missing value', () => {
    expect(evalExpr('$pregnancy.absent', base)).toBeUndefined()
    expect(evalExpr('$absent.x', { ...base, $absent: null })).toBeUndefined()
  })
  it('curated clinical functions ($fn)', () => {
    expect(evalExpr('$fn.gestationalAgeWeeks($pregnancy.lmp, $today)', base)).toBe(12)
    expect(evalExpr('$fn.imc($reponse.poids, $reponse.taille)', base)).toBe(22)
    expect(evalExpr('$fn.includes($reponse.dangers, "FIEVRE")', base)).toBe(true)
    expect(evalExpr('$fn.isBlank($reponse.absent)', base)).toBe(true)
  })
})

describe('evaluator — adversarial hardening', () => {
  it('STRICT EQUALITY: loose coercion is banned', () => {
    expect(evalExpr("'0' == 0", base)).toBe(false)
    expect(evalExpr("'' == 0", base)).toBe(false)
    expect(evalExpr('1 === 1', base)).toBe(true)
  })
  it('denies access to constructor / __proto__ / prototype', () => {
    expect(() => evalExpr('$reponse.constructor', base)).toThrow(ExprError)
    expect(() => evalExpr('$reponse.__proto__', base)).toThrow(ExprError)
    expect(() => evalExpr('$reponse["constructor"]', base)).toThrow(ExprError)
  })
  it('denies calls outside the $fn registry (object/string methods)', () => {
    expect(() => evalExpr('$str.toUpperCase()', base)).toThrow(ExprError)
    expect(() => evalExpr('$reponse.hasOwnProperty("poids")', base)).toThrow(ExprError)
  })
  it('denies member access on a function (anti prototype-pollution)', () => {
    expect(() => evalExpr('$fn.round.constructor', base)).toThrow(ExprError)
  })
  it('denies an unknown root identifier', () => {
    expect(() => evalExpr('window', base)).toThrow(ExprError)
    expect(() => evalExpr('globalThis', base)).toThrow(ExprError)
  })
  it('denies a non-existent $fn function', () => {
    expect(() => evalExpr('$fn.exec("rm -rf")', base)).toThrow(ExprError)
  })
  it('rejects unsupported syntax (assignment, object literal)', () => {
    expect(() => evalExpr('a = 1', base)).toThrow(ExprError)
    expect(() => evalExpr('({}).constructor', base)).toThrow(ExprError)
  })
  it('denies identifiers INHERITED from the prototype (constructor, toString)', () => {
    // `hasOwn` (not `in`) — prototype keys must not resolve as known identifiers.
    expect(() => evalExpr('constructor', base)).toThrow(ExprError)
    expect(() => evalExpr('toString', base)).toThrow(ExprError)
    expect(() => evalExpr('hasOwnProperty', base)).toThrow(ExprError)
  })
  it('denies calling a method INHERITED by the $fn registry (toString, hasOwnProperty)', () => {
    expect(() => evalExpr('$fn.toString()', base)).toThrow(ExprError)
    expect(() => evalExpr('$fn.hasOwnProperty("round")', base)).toThrow(ExprError)
    expect(() => evalExpr('$fn.valueOf()', base)).toThrow(ExprError)
  })
})

describe('evaluator — depth guard (step 0.4)', () => {
  it('rejects an over-deep expression (stack-overflow guard, MAX_DEPTH)', () => {
    const deep = '1' + '+1'.repeat(60)
    expect(() => evalExpr(deep, base)).toThrow(ExprError)
    expect(() => evalExpr(deep, base)).toThrow(/maximum depth/)
  })

  it('accepts an equivalent shallow expression', () => {
    expect(evalExpr('1' + '+1'.repeat(5), base)).toBe(6)
  })
})

describe('expressionIdentifiers — static reading, no evaluation', () => {
  it('collects root identifiers across every allowed node type', () => {
    expect(expressionIdentifiers('$a + $b * ($c ? $d : $e)').sort()).toEqual([
      '$a',
      '$b',
      '$c',
      '$d',
      '$e',
    ])
    expect(expressionIdentifiers('$fn.round($x, 2)').sort()).toEqual(['$fn', '$x'])
    expect(expressionIdentifiers('[$a, !$b, -$c]').sort()).toEqual(['$a', '$b', '$c'])
  })

  it('a non-computed member is a KEY, a computed one is a name to resolve', () => {
    expect(expressionIdentifiers('$obj.field')).toEqual(['$obj'])
    expect(expressionIdentifiers('$obj[$key].sub').sort()).toEqual(['$key', '$obj'])
  })

  it('sees a branch the evaluator short-circuits past', () => {
    // Static walk must see `$typo` even when eval short-circuits past it.
    expect(evalExpr('false && $typo', base)).toBe(false)
    expect(expressionIdentifiers('false && $typo')).toEqual(['$typo'])
  })

  it('refuses the same node types the evaluator refuses', () => {
    expect(() => expressionIdentifiers('$a = 1')).toThrow(ExprError)
  })

  it('applies the same depth cap', () => {
    expect(() => expressionIdentifiers('1' + '+1'.repeat(60))).toThrow(/maximum depth/)
  })
})
