/**
 * Escape a value for a CSV cell, defusing BOTH CSV structure and spreadsheet FORMULA injection.
 *
 * Structure: a value containing a quote, comma or newline is wrapped in quotes (quotes doubled).
 *
 * Formula injection: a leading `= + - @`, tab or carriage return makes
 * Excel/LibreOffice evaluate the cell as a formula — `=HYPERLINK(...)`, `=cmd|'/c ...'`, or silent
 * exfiltration via `=WEBSERVICE(...)`. Free-text patient fields (e.g. `region`) flow UNCHANGED into
 * the research and OMOP exports, so a value typed by a compromised or malicious data-entry user would
 * run on the researcher's machine when they open the file. De-identification protects confidentiality,
 * not against this. Prefixing such a value with a single quote makes the spreadsheet treat it as text.
 */
export function csvField(s: string): string {
  const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded
}
