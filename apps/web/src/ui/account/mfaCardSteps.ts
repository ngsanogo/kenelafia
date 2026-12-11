export type MfaCardStep<TSetup> =
  { kind: 'idle' } | { kind: 'proveCurrent' } | { kind: 'confirm'; setup: TSetup } | { kind: 'disable' }

export const cleanMfaCode = (value: string): string => value.replace(/\D/g, '').slice(0, 6)

export const isCompleteMfaCode = (value: string): boolean => /^\d{6}$/.test(value)

export function resetMfaStep<TSetup>(
  next: MfaCardStep<TSetup>,
  setStep: (step: MfaCardStep<TSetup>) => void,
  setCode: (code: string) => void,
  setError: (error: string | null) => void,
  setNotice: (notice: string | null) => void,
): void {
  setStep(next)
  setCode('')
  setError(null)
  setNotice(null)
}
