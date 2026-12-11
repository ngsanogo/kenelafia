import { createNodeVitestConfig } from '@kenelafia/config/vitest/node'

// Coverage floors on files the suite exercises — do not force type-only modules into the denominator.
export default createNodeVitestConfig({
  test: {
    coverage: {
      provider: 'v8',
      thresholds: {
        statements: 94,
        branches: 87,
        functions: 97,
        lines: 97,
      },
    },
  },
})
