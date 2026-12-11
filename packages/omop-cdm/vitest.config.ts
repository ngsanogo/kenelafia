import { createNodeVitestConfig } from '@kenelafia/config/vitest/node'

export default createNodeVitestConfig({
  test: {
    coverage: {
      provider: 'v8',
      thresholds: {
        statements: 92,
        branches: 70,
        functions: 94,
        lines: 92,
      },
    },
  },
})
