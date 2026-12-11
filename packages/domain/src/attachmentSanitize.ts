/**
 * Attachment intake hygiene: opaque storage names, no identifying filenames on the wire metadata
 * by default, and strip of JPEG / PNG / PDF metadata containers at import.
 *
 * Bytes stay sealed under the site DEK; this module only prepares the cleartext before seal.
 */

/** Extension inferred from a safe MIME type — never from a user-supplied filename. */
const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}

/**
 * Opaque display/storage stem derived from the attachment UUID. Never includes the original
 * filename — that is the classic place identities hide.
 */
export function opaqueAttachmentFileName(attachmentId: string, contentType: string): string {
  const ext = EXT_BY_TYPE[contentType] ?? 'bin'
  const stem = attachmentId.replace(/-/g, '').slice(0, 16)
  return `${stem}.${ext}`
}

/** Title shown in the chart: operator text, else a neutral default — never the raw OS filename. */
export function safeAttachmentTitle(title: string | undefined, fallback = 'Document'): string {
  const t = title?.trim()
  return t && t.length > 0 ? t.slice(0, 200) : fallback
}

/**
 * Strip identifying metadata the format makes cheap to remove, without re-encoding the content:
 *
 * - **JPEG** — APP1 (EXIF / XMP) and APP2 (ICC, often device-specific) segments.
 * - **PNG** — `tEXt`, `iTXt`, `zTXt` (free-text keywords, author, software, comments), `eXIf`
 *   (camera / GPS) and `tIME` (last-modified stamp) chunks. The image chunks keep their own CRC.
 * - **PDF** — the values of the document Info dictionary (`Title`, `Author`, `Subject`, `Keywords`,
 *   `Creator`, `Producer`, `CreationDate`, `ModDate`) and the body of every `/Metadata` XMP stream
 *   are blanked IN PLACE, byte for byte, so every cross-reference offset stays valid and no PDF
 *   rewriter is needed.
 *
 * Known limits (stated, not hidden): a PDF whose Info dictionary or Metadata stream lives inside a
 * compressed object stream, and an encrypted PDF, are returned as they are; WebP drops RIFF `EXIF`
 * / `XMP ` chunks only (not ICCP / ANIM); pixel content itself (a face, a name written on a scan)
 * is out of scope for any metadata strip.
 *
 * Fail-soft: if the buffer is not the claimed format, or parsing fails, the original bytes are
 * returned so a clinical document is never dropped because of a sanitizer bug.
 */
export function stripImageMetadata(bytes: ArrayBuffer, contentType: string): ArrayBuffer {
  try {
    if (contentType === 'image/jpeg' || contentType === 'image/jpg') {
      return stripJpegAppSegments(new Uint8Array(bytes)).buffer.slice(0) as ArrayBuffer
    }
    if (contentType === 'image/png') {
      return stripPngTextChunks(new Uint8Array(bytes), bytes)
    }
    if (contentType === 'image/webp') {
      return stripWebpMetadataChunks(new Uint8Array(bytes), bytes)
    }
    if (contentType === 'application/pdf') {
      return sanitizePdf(new Uint8Array(bytes), bytes)
    }
    return bytes
  } catch {
    return bytes
  }
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** Ancillary chunks that carry free text, camera data or a timestamp. */
const PNG_DROPPED_CHUNKS = new Set(['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME'])

function stripPngTextChunks(input: Uint8Array, original: ArrayBuffer): ArrayBuffer {
  if (input.length < 8 || PNG_SIGNATURE.some((b, k) => input[k] !== b)) return original
  const kept: Uint8Array[] = [input.subarray(0, 8)]
  let dropped = false
  let i = 8
  while (i + 12 <= input.length) {
    const len = ((input[i] << 24) | (input[i + 1] << 16) | (input[i + 2] << 8) | input[i + 3]) >>> 0
    const end = i + 12 + len
    if (end > input.length) return original
    const type = String.fromCharCode(input[i + 4], input[i + 5], input[i + 6], input[i + 7])
    if (PNG_DROPPED_CHUNKS.has(type)) dropped = true
    else kept.push(input.subarray(i, end))
    i = end
    if (type === 'IEND') break
  }
  if (!dropped) return original
  const out = new Uint8Array(kept.reduce((n, part) => n + part.length, 0))
  let at = 0
  for (const part of kept) {
    out.set(part, at)
    at += part.length
  }
  return out.buffer
}

const PDF_INFO_KEYS = [
  'Title',
  'Author',
  'Subject',
  'Keywords',
  'Creator',
  'Producer',
  'CreationDate',
  'ModDate',
]

/** End index (exclusive) of the PDF string that starts at `start` (`(` literal or `<` hex), or -1. */
function pdfStringEnd(text: string, start: number): number {
  if (text[start] === '(') {
    let depth = 0
    for (let k = start; k < text.length; k++) {
      const c = text[k]
      if (c === '\\') k++
      else if (c === '(') depth++
      else if (c === ')' && --depth === 0) return k + 1
    }
    return -1
  }
  if (text[start] === '<' && text[start + 1] !== '<') {
    const close = text.indexOf('>', start)
    return close < 0 ? -1 : close + 1
  }
  return -1
}

function sanitizePdf(input: Uint8Array, original: ArrayBuffer): ArrayBuffer {
  if (input.length < 8 || String.fromCharCode(...input.subarray(0, 5)) !== '%PDF-') return original
  // latin1 keeps one character per byte, so a character index IS a byte offset.
  const text = new TextDecoder('latin1').decode(input)
  const out = input.slice()
  const infoChanged = blankPdfInfoInto(text, out)
  const metaChanged = blankPdfMetadataStreamsInto(text, out)
  return infoChanged || metaChanged ? out.buffer : original
}

function blankPdfInfoInto(text: string, out: Uint8Array): boolean {
  let changed = false
  const refs = new Set<string>()
  for (const m of text.matchAll(/\/Info\s+(\d+)\s+(\d+)\s+R/g)) refs.add(`${m[1]} ${m[2]}`)
  for (const ref of refs) {
    const [num, gen] = ref.split(' ')
    // An incremental update redefines the object: blank every definition, not only the first.
    for (const def of text.matchAll(new RegExp(`(?:^|[\\s>])${num}\\s+${gen}\\s+obj\\b`, 'g'))) {
      const bodyStart = (def.index ?? 0) + def[0].length
      const bodyEnd = text.indexOf('endobj', bodyStart)
      if (bodyEnd < 0) continue
      const body = text.slice(bodyStart, bodyEnd)
      for (const key of PDF_INFO_KEYS) {
        for (const k of body.matchAll(new RegExp(`/${key}\\s*(?=[(<])`, 'g'))) {
          const valueStart = bodyStart + (k.index ?? 0) + k[0].length
          const valueEnd = pdfStringEnd(text, valueStart)
          if (valueEnd < 0) continue
          // Keep the delimiters; blank the inside with the same number of bytes.
          const hex = text[valueStart] === '<'
          for (let b = valueStart + 1; b < valueEnd - 1; b++) out[b] = hex ? 0x30 : 0x20
          changed = true
        }
      }
    }
  }
  return changed
}

/**
 * Blank the body of every `/Metadata` stream (XMP packet) referenced as `/Metadata N G R`.
 * Length and stream delimiters stay put so the xref table remains valid.
 */
function blankPdfMetadataStreamsInto(text: string, out: Uint8Array): boolean {
  let changed = false
  const refs = new Set<string>()
  for (const m of text.matchAll(/\/Metadata\s+(\d+)\s+(\d+)\s+R/g)) refs.add(`${m[1]} ${m[2]}`)
  for (const ref of refs) {
    const [num, gen] = ref.split(' ')
    for (const def of text.matchAll(new RegExp(`(?:^|[\\s>])${num}\\s+${gen}\\s+obj\\b`, 'g'))) {
      const bodyStart = (def.index ?? 0) + def[0].length
      const bodyEnd = text.indexOf('endobj', bodyStart)
      if (bodyEnd < 0) continue
      const body = text.slice(bodyStart, bodyEnd)
      // Only touch objects that declare themselves as Metadata/XML streams.
      if (!/\/Type\s*\/Metadata/.test(body) && !/\/Subtype\s*\/XML/.test(body)) continue
      const streamHdr = body.match(/\bstream\r?\n/)
      if (!streamHdr || streamHdr.index === undefined) continue
      const streamStart = bodyStart + streamHdr.index + streamHdr[0].length
      const endStreamRel = text.indexOf('endstream', streamStart)
      if (endStreamRel < 0 || endStreamRel > bodyEnd) continue
      // Drop a trailing CR/LF that belongs to the endstream line, not the payload.
      let streamEnd = endStreamRel
      if (streamEnd > streamStart && text[streamEnd - 1] === '\n') streamEnd--
      if (streamEnd > streamStart && text[streamEnd - 1] === '\r') streamEnd--
      for (let b = streamStart; b < streamEnd; b++) out[b] = 0x20
      changed = true
    }
  }
  return changed
}

/** RIFF FourCCs that carry camera / GPS / XMP sidecar data in a WebP. */
const WEBP_DROPPED_CHUNKS = new Set(['EXIF', 'XMP '])

/**
 * Drop WebP RIFF `EXIF` and `XMP ` chunks. Rebuilds the RIFF size field so the container stays
 * valid. Unknown or truncated walks return the original buffer (fail-soft).
 */
function stripWebpMetadataChunks(input: Uint8Array, original: ArrayBuffer): ArrayBuffer {
  if (
    input.length < 12 ||
    String.fromCharCode(input[0], input[1], input[2], input[3]) !== 'RIFF' ||
    String.fromCharCode(input[8], input[9], input[10], input[11]) !== 'WEBP'
  ) {
    return original
  }
  const kept: Uint8Array[] = []
  let dropped = false
  let i = 12
  while (i + 8 <= input.length) {
    const type = String.fromCharCode(input[i], input[i + 1], input[i + 2], input[i + 3])
    const size = input[i + 4] | (input[i + 5] << 8) | (input[i + 6] << 16) | (input[i + 7] << 24)
    const payload = size + (size & 1) // pad to even
    const end = i + 8 + payload
    if (size < 0 || end > input.length) return original
    if (WEBP_DROPPED_CHUNKS.has(type)) dropped = true
    else kept.push(input.subarray(i, end))
    i = end
  }
  if (!dropped) return original
  const bodyLen = kept.reduce((n, part) => n + part.length, 0)
  // RIFF size = 4 (WEBP) + body; total file = 8 + riffSize.
  const riffSize = 4 + bodyLen
  const out = new Uint8Array(8 + riffSize)
  out[0] = 0x52
  out[1] = 0x49
  out[2] = 0x46
  out[3] = 0x46
  out[4] = riffSize & 0xff
  out[5] = (riffSize >> 8) & 0xff
  out[6] = (riffSize >> 16) & 0xff
  out[7] = (riffSize >> 24) & 0xff
  out[8] = 0x57
  out[9] = 0x45
  out[10] = 0x42
  out[11] = 0x50
  let at = 12
  for (const part of kept) {
    out.set(part, at)
    at += part.length
  }
  return out.buffer
}

function stripJpegAppSegments(input: Uint8Array): Uint8Array {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) return input
  const out: number[] = [0xff, 0xd8]
  let i = 2
  while (i + 1 < input.length) {
    if (input[i] !== 0xff) {
      // Entropy-coded data — copy the rest.
      for (; i < input.length; i++) out.push(input[i])
      break
    }
    const marker = input[i + 1]
    // Standalone markers without length (incl. EOI 0xD9, RSTn).
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      out.push(0xff, marker)
      i += 2
      if (marker === 0xd9) break
      continue
    }
    if (i + 3 >= input.length) break
    const len = (input[i + 2] << 8) | input[i + 3]
    if (len < 2 || i + 2 + len > input.length) break
    // Drop APP1 (EXIF/XMP) and APP2 (ICC often embeds device info; drop for hygiene).
    const drop = marker === 0xe1 || marker === 0xe2
    if (!drop) {
      for (let j = 0; j < 2 + len; j++) out.push(input[i + j])
    }
    i += 2 + len
    if (marker === 0xda) {
      // SOS — copy remainder (compressed scan).
      for (; i < input.length; i++) out.push(input[i])
      break
    }
  }
  return Uint8Array.from(out)
}
