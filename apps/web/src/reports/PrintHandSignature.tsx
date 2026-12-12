import { S, fmt } from '@/i18n'

/** Who wrote a document signed by hand, their professional number, and room to sign and stamp. */
export function PrintHandSignature({ name, number }: { name: string; number?: string }) {
  return (
    <div className="mt-4 flex items-end justify-between gap-4">
      <div className="text-[#5c635e]">
        <p>
          {S.documents.practitioner} : <span className="text-[#191d1a]">{name}</span>
        </p>
        {number ? <p className="mt-1">{fmt(S.documents.professionalNumber, { number })}</p> : null}
      </div>
      <div className="mt-16 w-56 border-t border-[#d3d6cf] pt-1 text-center text-[#5c635e]">
        {S.documents.signature}
      </div>
    </div>
  )
}
