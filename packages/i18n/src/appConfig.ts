/**
 * Runtime deployment config from `/config.js` (`window.__APP_CONFIG__`).
 * Locale defaults live here too; legal publisher fields are optional and filled by the operator.
 */

export interface OperatorLegalIdentity {
  /** Legal name of the platform publisher / operator. */
  publisherName: string
  /** Postal address of the publisher. */
  publisherAddress: string
  /** Public contact (e-mail or phone) for the publisher. */
  publisherContact: string
  /** Hosting / infrastructure provider named in the imprint. */
  hostingProvider: string
  /** Data-protection contact (DPO or equivalent), when local law requires one. */
  dpoContact: string
}

const EMPTY_LEGAL: OperatorLegalIdentity = {
  publisherName: '',
  publisherAddress: '',
  publisherContact: '',
  hostingProvider: '',
  dpoContact: '',
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Publisher / hosting / DPO identity injected at container start.
 * Empty fields mean the operator has not filled them yet — the UI says so, and never invents one.
 */
export function readOperatorLegal(): OperatorLegalIdentity {
  const runtime = (globalThis as { __APP_CONFIG__?: { legal?: unknown } }).__APP_CONFIG__?.legal
  if (!runtime || typeof runtime !== 'object') return { ...EMPTY_LEGAL }
  const legal = runtime as Record<string, unknown>
  return {
    publisherName: asTrimmedString(legal.publisherName),
    publisherAddress: asTrimmedString(legal.publisherAddress),
    publisherContact: asTrimmedString(legal.publisherContact),
    hostingProvider: asTrimmedString(legal.hostingProvider),
    dpoContact: asTrimmedString(legal.dpoContact),
  }
}

/** How a facility reaches the operator's support; an empty field is not shown. */
export interface SupportContact {
  phone: string
  email: string
  /** A WhatsApp number, as people type it; the screen builds the wa.me link from its digits. */
  whatsapp: string
  /** Opening hours in the operator's words. */
  hours: string
}

/** The support contact injected at container start (`SUPPORT_*`), blank when unset. */
export function readSupportContact(): SupportContact {
  const runtime = (globalThis as { __APP_CONFIG__?: { support?: unknown } }).__APP_CONFIG__?.support
  const support = runtime && typeof runtime === 'object' ? (runtime as Record<string, unknown>) : {}
  return {
    phone: asTrimmedString(support.phone),
    email: asTrimmedString(support.email),
    whatsapp: asTrimmedString(support.whatsapp),
    hours: asTrimmedString(support.hours),
  }
}

/**
 * A WhatsApp chat link from a number as people type it: digits only, as `wa.me` expects.
 * `null` when there are not enough digits to be a phone number.
 */
export function whatsappHref(number: string): string | null {
  const digits = number.replace(/\D/g, '')
  return digits.length >= 6 ? `https://wa.me/${digits}` : null
}
