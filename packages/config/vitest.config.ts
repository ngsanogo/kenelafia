import { defineConfig } from 'vitest/config'
import { createNodeVitestConfig } from './vitest/node.js'

// Coverage floors extend the ratchet to the root-env loader: thresholds apply to
// suite-exercised files only, at the last measure rounded down. A ratchet, never a target.
export default defineConfig(
  createNodeVitestConfig({
    test: {
      include: ['env/**/*.test.ts'],
      coverage: {
        provider: 'v8',
        include: ['env/**/*.js'],
        // The two-line side-effect entry runs in a child process (env/load.test.ts), which this
        // process's coverage cannot see.
        exclude: ['env/load.js'],
        thresholds: {
          statements: 91,
          branches: 89,
          functions: 100,
          lines: 96,
        },
      },
    },
  }),
)
