/** Drop trailing slashes. An empty result becomes `/`, as a lone `/` must stay a path. */
export function trimTrailingSlashes(pathname: string): string {
  let end = pathname.length
  while (end > 0 && pathname.charCodeAt(end - 1) === 47) end -= 1
  return pathname.slice(0, end) || '/'
}
