import type { FieldError } from '@kenelafia/api-contract'

/** JSON body that is a non-null, non-array object. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** A body that is not even an object: one error, naming the body itself. */
export const BODY_REQUIRED: FieldError = { field: 'body', code: 'validation.invalid_type' }

/**
 * Names every absent field rather than only the first. The client can then mark
 * up a whole form in one pass.
 */
export function requiredFields(fields: Record<string, unknown>): FieldError[] {
  return Object.entries(fields)
    .filter(([, value]) => !value)
    .map(([field]) => ({ field, code: 'validation.required' }) satisfies FieldError)
}

/**
 * A short code string from a body field. Anything longer than a code is refused before it
 * reaches the verifier — the verifier would refuse it too, but a bounded field is a property of
 * the route, not of whatever function it happens to call today.
 */
export function codeField(raw: Record<string, unknown>, field: string): string | undefined {
  const value = raw[field]
  return typeof value === 'string' && value.length <= 16 ? value : undefined
}
