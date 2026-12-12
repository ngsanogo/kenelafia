/**
 * Text of a file that a spreadsheet wrote. "CSV" says nothing of the encoding: Excel on Windows
 * writes the machine's own unless "CSV UTF-8" is picked, and its "Unicode text" is UTF-16. Read as
 * UTF-8 regardless, each accent becomes "�": a name is stored wrong, and no longer matches its record.
 */
export function decodeSpreadsheetText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Accents in the Windows encoding are never valid UTF-8, so a file of names cannot pass for it.
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
