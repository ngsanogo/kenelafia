import { describe, expect, it } from 'vitest'
import { patientFr } from './fr'
import { patientEn } from './en'

/** Every leaf of a bundle, as `[dot path, value]`. */
function leaves(node: unknown, prefix = ''): [string, string][] {
  if (typeof node === 'string') return [[prefix, node]]
  return Object.entries(node as Record<string, unknown>).flatMap(([key, value]) =>
    leaves(value, prefix ? `${prefix}.${key}` : key),
  )
}

const placeholders = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

/** Spelled the same in both languages: a unit, a currency, a service's name, one word. */
const IDENTICAL_ON_PURPOSE = new Set([
  'minutes', // {n} min
  'price', // {amount} FCFA
  'calendarSummary', // {motive} – {site}
  'payment.mobile-money', // Mobile money
  'specialty.nutrition', // Nutrition
  'relation.parent', // parent — the same word for a mother or a father in both
  'home.brand', // product name
  'pro.previewPatient', // fictional showcase name (same in both locales)
  'pro.supportWhatsapp', // WhatsApp (a product name)
  'legal.mentions.supportWhatsappLabel', // WhatsApp (a product name)
  'pro.posts.1.title', // Consultation
  'directory.headingSpecialty', // "{specialty}" — the label is already localised
  'directory.firstOpening', // "{date} · {time}" — same skeleton
  'legal.links.cookies',
  'legal.mentions.contactLabel',
  'legal.cookies.pageTitle',
  'legal.cgu.contactHeading',
])

describe('the patient pages’ strings', () => {
  const fr = leaves(patientFr)
  const en = new Map(leaves(patientEn))

  it('are all written, in both languages', () => {
    expect(fr.length).toBeGreaterThan(80)
    for (const [path, text] of fr) {
      expect(text.trim(), path).not.toBe('')
      expect(en.get(path)?.trim(), path).toBeTruthy()
    }
  })

  it('keep the same placeholders in English, so no value goes missing on screen', () => {
    for (const [path, text] of fr)
      expect(placeholders(en.get(path) ?? ''), path).toEqual(placeholders(text))
  })

  it('are translated, except the few spelled the same in both languages', () => {
    const untranslated = fr
      .filter(([path, text]) => !IDENTICAL_ON_PURPOSE.has(path) && en.get(path) === text)
      .map(([path]) => path)
    expect(untranslated).toEqual([])
    for (const path of IDENTICAL_ON_PURPOSE) expect(en.has(path), path).toBe(true)
  })
})
