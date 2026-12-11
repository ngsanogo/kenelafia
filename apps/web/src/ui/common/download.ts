/**
 * Browser-side TEXT file download — SSOT for the "download" gesture. One path for all exports
 * (FHIR, cohort CSV/JSON, DHIS2, backup): Blob → ephemeral object URL → click → URL revocation.
 * 100% offline (no network). Separates export business logic (which produces pure, testable STRINGS)
 * from the UI gesture (which delivers them): export modules never need to know the DOM.
 */
export function downloadTextFile(content: string, filename: string, type: string): void {
  downloadBlob(new Blob([content], { type }), filename)
}

/** Download binary (ZIP archive, etc.). */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}
