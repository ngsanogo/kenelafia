import { describe, expect, it } from 'vitest'
import { opaqueAttachmentFileName, safeAttachmentTitle, stripImageMetadata } from './attachmentSanitize'

describe('attachmentSanitize', () => {
  it('builds an opaque name from the attachment id and MIME', () => {
    expect(opaqueAttachmentFileName('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 'image/jpeg')).toBe(
      'aaaaaaaabbbb4ccc.jpg',
    )
    expect(opaqueAttachmentFileName('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', 'application/pdf')).toBe(
      'aaaaaaaabbbb4ccc.pdf',
    )
  })

  it('never uses the OS filename as the default title', () => {
    expect(safeAttachmentTitle(undefined)).toBe('Document')
    expect(safeAttachmentTitle("  Carte d'identité Jean Dupont.pdf  ")).toBe(
      "Carte d'identité Jean Dupont.pdf",
    )
  })

  it('strips JPEG APP1 EXIF while keeping the SOI/EOI frame', () => {
    // Minimal JPEG: SOI + APP1 (len=4) + EOI
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x04, 0x00, 0x00, 0xff, 0xd9])
    const cleaned = new Uint8Array(stripImageMetadata(jpeg.buffer, 'image/jpeg'))
    expect(cleaned[0]).toBe(0xff)
    expect(cleaned[1]).toBe(0xd8)
    expect(cleaned).toEqual(Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]))
  })

  it('leaves an unsupported type, and bytes that are not the claimed format, untouched', () => {
    const notPng = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]).buffer
    expect(stripImageMetadata(notPng, 'image/png')).toBe(notPng)
    const notWebp = Uint8Array.from([0x52, 0x49, 0x46, 0x46]).buffer
    expect(stripImageMetadata(notWebp, 'image/webp')).toBe(notWebp)
    const notPdf = new TextEncoder().encode('hello').buffer
    expect(stripImageMetadata(notPdf, 'application/pdf')).toBe(notPdf)
  })
})

describe('attachmentSanitize — WebP RIFF metadata', () => {
  function riffChunk(type: string, data: number[]): number[] {
    const size = data.length
    const pad = size & 1 ? [0] : []
    return [
      ...[...type].map((c) => c.charCodeAt(0)),
      size & 0xff,
      (size >> 8) & 0xff,
      (size >> 16) & 0xff,
      (size >> 24) & 0xff,
      ...data,
      ...pad,
    ]
  }

  it('drops EXIF and XMP chunks and rewrites the RIFF size', () => {
    const vp8 = riffChunk('VP8 ', [1, 2, 3, 4])
    const exif = riffChunk(
      'EXIF',
      Array.from('GPS-Jean', (c) => c.charCodeAt(0)),
    )
    const xmp = riffChunk(
      'XMP ',
      Array.from('patient', (c) => c.charCodeAt(0)),
    )
    const body = [...vp8, ...exif, ...xmp]
    const dirty = Uint8Array.from([
      ...'RIFF'.split('').map((c) => c.charCodeAt(0)),
      (4 + body.length) & 0xff,
      ((4 + body.length) >> 8) & 0xff,
      0,
      0,
      ...'WEBP'.split('').map((c) => c.charCodeAt(0)),
      ...body,
    ])
    const cleaned = new Uint8Array(stripImageMetadata(dirty.buffer, 'image/webp'))
    const asText = new TextDecoder('latin1').decode(cleaned)
    expect(asText).not.toMatch(/GPS-Jean|patient/)
    expect(asText.slice(0, 4)).toBe('RIFF')
    expect(asText.slice(8, 12)).toBe('WEBP')
    expect(asText).toContain('VP8 ')
    expect(cleaned.length).toBe(12 + vp8.length)
  })

  it('returns the same buffer when no EXIF/XMP chunk is present', () => {
    const vp8 = riffChunk('VP8 ', [9, 8, 7])
    const clean = Uint8Array.from([
      ...'RIFF'.split('').map((c) => c.charCodeAt(0)),
      (4 + vp8.length) & 0xff,
      0,
      0,
      0,
      ...'WEBP'.split('').map((c) => c.charCodeAt(0)),
      ...vp8,
    ]).buffer
    expect(stripImageMetadata(clean, 'image/webp')).toBe(clean)
  })
})

/** Dummy CRC — sanitizer copies kept chunks verbatim and never recomputes. */
function pngChunk(type: string, data: number[]): number[] {
  const len = data.length
  return [
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
    ...[...type].map((c) => c.charCodeAt(0)),
    ...data,
    0xde,
    0xad,
    0xbe,
    0xef,
  ]
}

describe('attachmentSanitize — PNG', () => {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  const ihdr = pngChunk('IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
  const idat = pngChunk('IDAT', [1, 2, 3])
  const iend = pngChunk('IEND', [])
  const text = (s: string) => [...s].map((c) => c.charCodeAt(0))

  it('drops tEXt / iTXt / zTXt / eXIf / tIME and keeps every image chunk byte for byte', () => {
    const dirty = Uint8Array.from([
      ...signature,
      ...ihdr,
      ...pngChunk('tEXt', text('Author\0Jean Dupont')),
      ...pngChunk('iTXt', text('Comment\0\0\0\0\0patient')),
      ...idat,
      ...pngChunk('zTXt', text('Software\0\0xx')),
      ...pngChunk('eXIf', text('GPS')),
      ...pngChunk('tIME', [7, 234, 10, 10, 1, 2, 3]),
      ...iend,
    ])
    const cleaned = new Uint8Array(stripImageMetadata(dirty.buffer, 'image/png'))
    expect(cleaned).toEqual(Uint8Array.from([...signature, ...ihdr, ...idat, ...iend]))
    const asText = new TextDecoder('latin1').decode(cleaned)
    expect(asText).not.toMatch(/Dupont|patient|Software|GPS/)
  })

  it('returns the same buffer when nothing identifying is present or the chunk walk is corrupt', () => {
    const clean = Uint8Array.from([...signature, ...ihdr, ...idat, ...iend]).buffer
    expect(stripImageMetadata(clean, 'image/png')).toBe(clean)
    // Truncated chunk length: fail-soft, original bytes back.
    const truncated = Uint8Array.from([
      ...signature,
      ...ihdr,
      0x00,
      0x00,
      0xff,
      0xff,
      0x74,
      0x45,
      0x58,
      0x74,
    ]).buffer
    expect(stripImageMetadata(truncated, 'image/png')).toBe(truncated)
  })
})

describe('attachmentSanitize — PDF Info dictionary', () => {
  const pdf = [
    '%PDF-1.4',
    '1 0 obj',
    '<< /Type /Catalog /Pages 2 0 R >>',
    'endobj',
    '2 0 obj',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    'endobj',
    '3 0 obj',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>',
    'endobj',
    '4 0 obj',
    '<< /Title (Dossier Jean \\(Dupont\\)) /Author (Dr Awa Diop) /Producer <FEFF0057> /CreationDate (D:20261010) >>',
    'endobj',
    'trailer',
    '<< /Root 1 0 R /Size 5 /Info 4 0 R >>',
    '%%EOF',
  ].join('\n')

  it('blanks the Info values in place: same length, same offsets, no name left', () => {
    const bytes = new TextEncoder().encode(pdf)
    const out = stripImageMetadata(bytes.buffer, 'application/pdf')
    const cleaned = new TextDecoder('latin1').decode(out)
    expect(out.byteLength).toBe(bytes.byteLength)
    expect(cleaned).not.toMatch(/Dupont|Awa|Diop|20261010|0057/)
    expect(cleaned).toContain('/Type /Catalog')
    expect(cleaned).toContain('/Info 4 0 R')
    expect(cleaned).toMatch(/\/Title \(\s+\)/)
    expect(cleaned).toMatch(/\/Producer <0+>/)
  })

  it('blanks every definition of the Info object left by an incremental update', () => {
    const updated = `${pdf}\n4 0 obj\n<< /Author (Second Author) >>\nendobj\ntrailer\n<< /Info 4 0 R >>\n`
    const bytes = new TextEncoder().encode(updated)
    const cleaned = new TextDecoder('latin1').decode(stripImageMetadata(bytes.buffer, 'application/pdf'))
    expect(cleaned).not.toMatch(/Second Author|Awa Diop/)
  })

  it('returns the same buffer when the PDF has no Info dictionary to blank', () => {
    const bare = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n').buffer
    expect(stripImageMetadata(bare, 'application/pdf')).toBe(bare)
  })
})

describe('attachmentSanitize — PDF XMP Metadata stream', () => {
  const xmpBody =
    '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    '<dc:creator><rdf:Seq><rdf:li>Patient Jean Dupont</rdf:li></rdf:Seq></dc:creator>' +
    '</rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>'

  const pdfWithXmp = [
    '%PDF-1.4',
    '1 0 obj',
    '<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>',
    'endobj',
    '2 0 obj',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    'endobj',
    '3 0 obj',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>',
    'endobj',
    '5 0 obj',
    `<< /Type /Metadata /Subtype /XML /Length ${xmpBody.length} >>`,
    'stream',
    xmpBody,
    'endstream',
    'endobj',
    'trailer',
    '<< /Root 1 0 R /Size 6 >>',
    '%%EOF',
  ].join('\n')

  it('blanks the XMP stream body in place: same length, no creator name left', () => {
    const bytes = new TextEncoder().encode(pdfWithXmp)
    const out = stripImageMetadata(bytes.buffer, 'application/pdf')
    const cleaned = new TextDecoder('latin1').decode(out)
    expect(out.byteLength).toBe(bytes.byteLength)
    expect(cleaned).not.toMatch(/Dupont|Patient Jean|xmpmeta|dc:creator/)
    expect(cleaned).toContain('/Type /Metadata')
    expect(cleaned).toContain('/Metadata 5 0 R')
    expect(cleaned).toContain('stream')
    expect(cleaned).toContain('endstream')
  })

  it('leaves a non-Metadata stream referenced elsewhere untouched', () => {
    const content = 'BT /F1 12 Tf (hello) Tj ET'
    const pdf = [
      '%PDF-1.4',
      '1 0 obj',
      '<< /Type /Catalog /Pages 2 0 R >>',
      'endobj',
      '2 0 obj',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      'endobj',
      '3 0 obj',
      `<< /Type /Page /Parent 2 0 R /Contents 4 0 R /MediaBox [0 0 10 10] >>`,
      'endobj',
      '4 0 obj',
      `<< /Length ${content.length} >>`,
      'stream',
      content,
      'endstream',
      'endobj',
      'trailer',
      '<< /Root 1 0 R /Size 5 >>',
      '%%EOF',
    ].join('\n')
    const bytes = new TextEncoder().encode(pdf).buffer
    expect(stripImageMetadata(bytes, 'application/pdf')).toBe(bytes)
  })
})
