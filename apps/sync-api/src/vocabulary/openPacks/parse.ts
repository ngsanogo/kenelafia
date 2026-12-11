export interface ParsedConcept {
  concept_code: string
  concept_name: string
  domain_id: string
  vocabulary_id: string
  concept_class_id: string
  standard_concept: 'S' | 'C' | null
  invalid_reason: string | null
}

/** ZZ0 → ZZ0; ZZ00 → ZZ0.0; ZZ001 → ZZ0.01 (the CDC/NCHS order file has no dots). */
export function formatIcd10CmCode(raw: string): string {
  const c = raw.trim().toUpperCase()
  if (c.length <= 3) return c
  return `${c.slice(0, 3)}.${c.slice(3)}`
}

/**
 * CDC/NCHS `icd10cm_order_YYYY.txt` fixed layout:
 * order(5) + space + code(7) + space + flag(1) + space + short desc + long desc.
 */
export function parseIcd10CmOrderLine(line: string): ParsedConcept | null {
  const raw = line.replace(/\r$/, '')
  if (raw.length < 16) return null
  const codeRaw = raw.slice(6, 13).trim()
  const flag = raw.slice(14, 15)
  if (!codeRaw || (flag !== '0' && flag !== '1')) return null
  // Short description sits after the flag; long description repeats further right.
  // Prefer the short field (chars 16..60-ish) then fall back to the remainder.
  const rest = raw.slice(16).trim()
  const short = rest.length > 60 ? rest.slice(0, 60).trimEnd() : rest
  const name = (short || rest).slice(0, 255)
  if (!name) return null
  const billable = flag === '1'
  return {
    concept_code: formatIcd10CmCode(codeRaw),
    concept_name: name,
    domain_id: 'Condition',
    vocabulary_id: 'ICD10CM',
    concept_class_id: billable ? 'ICD10 code' : 'ICD10 Hierarchy',
    standard_concept: null,
    invalid_reason: null,
  }
}

/** CDC CVX flat file: `code|short|full|note|status|nonvaccine|updated`. */
export function parseCvxLine(line: string): ParsedConcept | null {
  const raw = line
    .replace(/^\uFEFF/, '')
    .replace(/\r$/, '')
    .trim()
  if (!raw || raw.startsWith('"CVX')) return null
  const parts = raw.split('|')
  if (parts.length < 5) return null
  const code = parts[0].trim()
  if (!/^\d+$/.test(code)) return null
  const short = parts[1].trim()
  const full = parts[2].trim()
  const status = parts[4].trim().toLowerCase()
  const name = (full || short).slice(0, 255)
  if (!name) return null
  const inactive = status === 'inactive'
  return {
    concept_code: code,
    concept_name: name,
    domain_id: 'Drug',
    vocabulary_id: 'CVX',
    concept_class_id: 'CVX',
    standard_concept: null,
    invalid_reason: inactive ? 'D' : null,
  }
}

/** CMS `icd10pcs_codes_YYYY.txt`: 7-char code immediately followed by the long title. */
export function parseIcd10PcsLine(line: string): ParsedConcept | null {
  const raw = line.replace(/\r$/, '')
  if (raw.length < 8) return null
  const code = raw.slice(0, 7).trim().toUpperCase()
  const name = raw.slice(7).trim().slice(0, 255)
  if (!/^[0-9A-HJ-NP-Z]{7}$/.test(code) || !name) return null
  return {
    concept_code: code,
    concept_name: name,
    domain_id: 'Procedure',
    vocabulary_id: 'ICD10PCS',
    concept_class_id: 'ICD10PCS',
    standard_concept: null,
    invalid_reason: null,
  }
}

/**
 * CMS Alpha-Numeric HCPCS (ANWEB) fixed layout (1-based positions from the record layout):
 * code 1–5, sequence 6–10, RIC 11, long desc 12–91, short 92–119.
 * RIC 3 = first line of a Level II procedure; RIC 7 = first line of a Level II modifier.
 * Numeric 5-digit CPT rows are skipped — AMA copyright (never ship CPT).
 * D codes are skipped — CDT, ADA copyright (CMS may carry them in HCPCS only for its own programs).
 */
export function parseHcpcsAnwebLine(line: string): ParsedConcept | null {
  const raw = line.replace(/\r$/, '')
  if (raw.length < 12) return null
  const ric = raw[10]
  const long = raw.slice(11, 91).trim()
  const short = raw.slice(91, 119).trim()
  const name = (long || short).slice(0, 255)
  if (!name) return null

  if (ric === '3') {
    const code = raw.slice(0, 5).trim().toUpperCase()
    // Level II only: letter + 4 digits. Pure digits are CPT — refuse.
    if (!/^[A-Z]\d{4}$/.test(code)) return null
    if (code.startsWith('D')) return null
    return {
      concept_code: code,
      concept_name: name,
      domain_id: code.startsWith('J') ? 'Drug' : 'Procedure',
      vocabulary_id: 'HCPCS',
      concept_class_id: 'HCPCS',
      standard_concept: null,
      invalid_reason: null,
    }
  }

  if (ric === '7') {
    const mod = raw.slice(3, 5).trim().toUpperCase()
    if (!/^[A-Z0-9]{2}$/.test(mod)) return null
    return {
      concept_code: mod,
      concept_name: name,
      domain_id: 'Observation',
      vocabulary_id: 'HCPCS',
      concept_class_id: 'HCPCS Modifier',
      standard_concept: null,
      invalid_reason: null,
    }
  }

  return null
}

/**
 * FDA `product.txt` (tab-separated). concept_code = PRODUCTNDC (dashed).
 * Excluded listings keep the row with invalid_reason D so warehouse joins still resolve.
 */
export function parseNdcProductLine(line: string, header?: string[]): ParsedConcept | null {
  const raw = line.replace(/^\uFEFF/, '').replace(/\r$/, '')
  if (!raw || raw.startsWith('PRODUCTID')) return null
  const cols = raw.split('\t')
  const idx = (name: string) => (header ? header.indexOf(name) : -1)
  const get = (name: string, fallbackIndex: number) => {
    const i = idx(name)
    return (i >= 0 ? cols[i] : cols[fallbackIndex])?.trim() ?? ''
  }
  // Fallback column indices when the FDA header row is missing.
  const ndc = get('PRODUCTNDC', 1)
  if (!/^\d{4,5}-\d{3,4}$/.test(ndc)) return null
  const proprietary = get('PROPRIETARYNAME', 3)
  const nonproprietary = get('NONPROPRIETARYNAME', 5)
  const name = (
    proprietary ? (nonproprietary ? `${proprietary} (${nonproprietary})` : proprietary) : nonproprietary
  ).slice(0, 255)
  if (!name) return null
  const exclude = get('NDC_EXCLUDE_FLAG', 18).toUpperCase()
  return {
    concept_code: ndc,
    concept_name: name,
    domain_id: 'Drug',
    vocabulary_id: 'NDC',
    concept_class_id: 'NDC Product',
    standard_concept: null,
    invalid_reason: exclude && exclude !== 'N' ? 'D' : null,
  }
}
