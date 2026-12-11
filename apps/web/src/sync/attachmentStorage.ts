/** Client-side object-storage flag; server may still refuse — uploads stay pending-upload. */
export function objectStorageConfigured(): boolean {
  // Vite injects VITE_* at build; Node CLI scripts read the same flag from process.env.
  if (import.meta.env?.VITE_OBJECT_STORAGE === 'true') return true
  if (typeof process !== 'undefined' && process.env.VITE_OBJECT_STORAGE === 'true') return true
  return false
}
