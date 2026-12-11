/**
 * Which stored content types may be previewed inline, and what everything else becomes.
 *
 * `blob:` URLs inherit the origin of the document that created them, so opening a stored
 * attachment with `window.open(URL.createObjectURL(blob))` runs it in the EHR's own origin — with
 * access to IndexedDB, the unlocked DEK and the authenticated `/api` surface — whenever the blob's
 * type is something the browser executes. The type is not trustworthy: `AttachmentsPanel` stores
 * whatever `file.type` the uploader declared, and sync replicates it to every workstation, so a
 * file declared `text/html` is all it takes — `script-src 'self'` from the page CSP is one config
 * value the operator could relax, not a control to rely on alone.
 *
 * Allowlist, not denylist: a new executable type invented by browsers must be inert here by
 * default. The server forces `application/octet-stream` on the pre-signed download
 * (`storage/s3.ts`), but that path is not this one — here the client decrypts and rebuilds the Blob
 * locally.
 */
const SAFE_INLINE_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/heic',
])

/** Anything not provably inert is handed to the browser as an opaque download. */
export const INERT_TYPE = 'application/octet-stream'

/**
 * The type to give a Blob before opening it in a tab. Parameters (`; charset=…`) are dropped before
 * matching, so `text/html; charset=utf-8` cannot slip past the set.
 */
export function safePreviewType(storedContentType: string | undefined): string {
  if (!storedContentType) return INERT_TYPE
  const essence = storedContentType.split(';')[0].trim().toLowerCase()
  return SAFE_INLINE_TYPES.has(essence) ? essence : INERT_TYPE
}
