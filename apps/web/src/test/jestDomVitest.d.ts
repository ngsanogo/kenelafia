/**
 * WHY: Vitest 5's `Assertion<R, T>` arity no longer merges with jest-dom's `Assertion<T>`, so
 * matchers vanish under `tsc` (`skipLibCheck` hides the node_modules error). Delete when jest-dom
 * ships a Vitest 5 declaration. Upstream: https://github.com/testing-library/jest-dom/issues/738.
 */
import type { TestingLibraryMatchers } from '@testing-library/jest-dom/matchers'

declare module 'vitest' {
  // eslint-disable-next-line typescript/no-empty-object-type -- a module augmentation is an empty body by construction: the members come from `extends`
  interface Matchers<R, T> extends TestingLibraryMatchers<unknown, R> {}
}
