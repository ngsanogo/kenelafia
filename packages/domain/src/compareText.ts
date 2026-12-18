/** Stable ascending string order for identifiers and codes (Sonar S2871). */
export function compareText(a: string, b: string): number {
  return a.localeCompare(b)
}
