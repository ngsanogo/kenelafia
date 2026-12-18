/** Drop trailing `/` without a quantified regex (Sonar S8786). Root `/` stays `/`. */
export function stripTrailingSlashes(pathname: string): string {
  let s = pathname
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return s || '/'
}
