import type { KenelafiaDB } from '@/repo/db/schema'
import type { AttachmentCategory } from '@kenelafia/domain/entities'
import type { Repositories } from '@/repo/repositories'
import type { WriteContext } from '@/repo/repository'
import { addAttachment } from '@/repo/attachments'

/** 1×1 PNG (red pixel) — minimal valid image for demo seeding. */
const DEMO_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** Minimal valid PDF (single empty page) — demo only. */
const DEMO_PDF_B64 =
  'JVBERi0xLjQKMSAwIG9iago8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgMiAwIFIKPj4KZW5kb2JqCjIgMCBvYmoKPDwKL1R5cGUgL1BhZ2VzCi9LaWRzIFszIDAgUl0KL0NvdW50IDEKPj4KZW5kb2JqCjMgMCBvYmoKPDwKL1R5cGUgL1BhZ2UKL01lZGlhQm94IFswIDAgMyAzXQo+PgplbmRvYmoKeHJlZgowIDQKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTIgMDAwMDAgbiAKMDAwMDAwMDEwMSAwMDAwMCBuIAp0cmFpbGVyCjw8Ci9TaXplIDQKL1Jvb3QgMSAwIFIKPj4Kc3RhcnR4cmVmCjE0OQolJUVPRgo='

function bytesFromBase64(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out.buffer
}

const DEMO_PNG_BYTES = bytesFromBase64(DEMO_PNG_B64)
const DEMO_PDF_BYTES = bytesFromBase64(DEMO_PDF_B64)

interface DemoAttachmentSpec {
  title: string
  category: AttachmentCategory
  contentType: 'image/png' | 'application/pdf'
  fileName: string
  bytes: ArrayBuffer
}

/** Synthetic attachment samples rotated across finished encounters. */
const DEMO_SPECS: readonly DemoAttachmentSpec[] = [
  {
    title: 'Résultat NFS (externe)',
    category: 'lab-result',
    contentType: 'application/pdf',
    fileName: 'nfs-externe-demo.pdf',
    bytes: DEMO_PDF_BYTES,
  },
  {
    title: 'Photo lésion cutanée',
    category: 'clinical-photo',
    contentType: 'image/png',
    fileName: 'photo-clinique-demo.png',
    bytes: DEMO_PNG_BYTES,
  },
  {
    title: 'Courrier cardiologue',
    category: 'referral',
    contentType: 'application/pdf',
    fileName: 'courrier-orientation-demo.pdf',
    bytes: DEMO_PDF_BYTES,
  },
  {
    title: 'Carte AMO (scan)',
    category: 'id-document',
    contentType: 'image/png',
    fileName: 'carte-assurance-demo.png',
    bytes: DEMO_PNG_BYTES,
  },
] as const

/** Synthetic samples on finished encounters so Documents / encounter panels are non-empty. */
export async function seedDemoAttachments(
  db: KenelafiaDB,
  repos: Repositories,
  ctx: WriteContext,
  max = 4,
): Promise<number> {
  // `status` is sealed — listActive() hydrates; filtering without hydrate sees undefined.
  const finished = (await repos.encounters.listActive())
    .filter((e) => e.status === 'finished')
    .sort((a, b) => (a.periodStart < b.periodStart ? 1 : a.periodStart > b.periodStart ? -1 : 0))
    .slice(0, max)

  let count = 0
  for (let i = 0; i < finished.length; i++) {
    const enc = finished[i]
    const spec = DEMO_SPECS[i % DEMO_SPECS.length]
    await addAttachment(
      db,
      repos,
      {
        patientId: enc.patientId,
        encounterId: enc.id,
        title: spec.title,
        category: spec.category,
        contentType: spec.contentType,
        fileName: spec.fileName,
        bytes: spec.bytes,
        note: 'Pièce jointe de démonstration',
      },
      ctx,
    )
    count++
  }
  return count
}
