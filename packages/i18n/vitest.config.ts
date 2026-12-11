import { createNodeVitestConfig } from '@kenelafia/config/vitest/node'

// Coverage floors extend the ratchet to i18n, which had none.
//
// SCOPED ON PURPOSE. `fr.ts` and `en.ts` are ~2 900 lines of string DATA each; they dominate any
// whole-package denominator and drag the number down whatever the logic does — a threshold set
// under that would be theatre. Their real invariant
// is SHAPE parity between the two bundles, and that is asserted directly by `en.test.ts`, not by
// a coverage percentage. So the ratchet covers the three modules that actually branch — locale
// precedence, `{key}` interpolation, bundle lookup — at the last measured ratchet, rounded down.
// A ratchet, never a target.
export default createNodeVitestConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/locale.ts', 'src/fmt.ts', 'src/bundles.ts'],
      thresholds: {
        statements: 96,
        branches: 89,
        functions: 100,
        lines: 100,
      },
    },
  },
})
