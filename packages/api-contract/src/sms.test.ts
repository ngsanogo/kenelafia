import { describe, expect, it } from 'vitest'
import {
  maskPhone,
  parseRecallRequest,
  parseSmsSettings,
  RECALLS_PER_REQUEST,
  plannedReminders,
  reminderKey,
  renderSms,
  smsLength,
  toGsm7,
} from './sms.js'

describe('smsLength', () => {
  it('counts a plain message in 160-character segments, and a longer one in 153', () => {
    expect(smsLength('a'.repeat(160))).toEqual({ encoding: 'gsm7', segments: 1 })
    expect(smsLength('a'.repeat(161))).toEqual({ encoding: 'gsm7', segments: 2 })
    expect(smsLength('€'.repeat(80))).toEqual({ encoding: 'gsm7', segments: 1 })
  })

  it('counts a message with one character outside GSM-7 in segments of 70, then 67', () => {
    expect(smsLength(`${'a'.repeat(69)}ê`)).toEqual({ encoding: 'ucs2', segments: 1 })
    expect(smsLength(`${'a'.repeat(70)}ê`)).toEqual({ encoding: 'ucs2', segments: 2 })
  })
})

describe('toGsm7', () => {
  it('keeps the accents GSM-7 has, and drops those it has not, so French costs one segment', () => {
    const text = toGsm7(
      'Rappel : rendez-vous à 09:00, prévu l’après-midi — à bientôt. Hôpital Saint-Benoît',
    )
    expect(text).toBe(
      "Rappel : rendez-vous à 09:00, prévu l'après-midi - à bientot. Hopital Saint-Benoit",
    )
    expect(smsLength(text).encoding).toBe('gsm7')
  })
})

describe('renderSms', () => {
  it('fills the known placeholders, drops a missing one, and leaves unknown braces as typed', () => {
    expect(
      renderSms('{site} : RDV le {date} à {time} avec {clinician}. {link} {other}', {
        site: 'Cabinet Démo',
        date: '13/10',
        time: '09:00',
        clinician: 'Dr Awa',
      }),
    ).toBe('Cabinet Démo : RDV le 13/10 à 09:00 avec Dr Awa. {other}')
  })
})

describe('plannedReminders', () => {
  it('plans each lead still ahead, and not a reminder whose time has passed', () => {
    expect(plannedReminders('2026-10-13T09:00:00', [48, 24, 2], '2026-10-12T10:00:00')).toEqual([
      { lead: 2, sendAt: '2026-10-13T07:00:00' },
    ])
    expect(plannedReminders('2026-10-13T09:00:00', [24, 2], '2026-10-11T08:00:00')).toEqual([
      { lead: 24, sendAt: '2026-10-12T09:00:00' },
      { lead: 2, sendAt: '2026-10-13T07:00:00' },
    ])
  })

  it('keys a reminder by its visit, lead and time, so a moved visit gets new ones', () => {
    expect(reminderKey('a:x', 24, '2026-10-13T09:00:00')).not.toBe(
      reminderKey('a:x', 24, '2026-10-13T10:00:00'),
    )
  })
})

describe('parseSmsSettings', () => {
  const valid = {
    enabled: true,
    leadHours: [2, 24],
    confirmation: 'RDV {date}',
    reminder: 'Rappel {date}',
  }

  it('reads valid settings, longest lead first', () => {
    expect(parseSmsSettings(valid)).toEqual({ ...valid, leadHours: [24, 2] })
  })

  it('refuses a lead it does not offer, an empty text, a text too long and a stray field', () => {
    expect(parseSmsSettings({ ...valid, leadHours: [12] })).toBeNull()
    expect(parseSmsSettings({ ...valid, reminder: ' ' })).toBeNull()
    expect(parseSmsSettings({ ...valid, confirmation: 'x'.repeat(321) })).toBeNull()
    expect(parseSmsSettings({ ...valid, sender: 'x' })).toBeNull()
  })

  it('reads a recall text when the facility wrote one, and refuses an empty one', () => {
    expect(parseSmsSettings({ ...valid, recall: ' Suivi : {link} ' })?.recall).toBe('Suivi : {link}')
    expect(parseSmsSettings(valid)).not.toHaveProperty('recall')
    expect(parseSmsSettings({ ...valid, recall: ' ' })).toBeNull()
  })

  it('reads an offer text when the facility wrote one, and refuses an empty one', () => {
    expect(parseSmsSettings({ ...valid, offer: ' Plus tôt : {date} {link} ' })?.offer).toBe(
      'Plus tôt : {date} {link}',
    )
    expect(parseSmsSettings(valid)).not.toHaveProperty('offer')
    expect(parseSmsSettings({ ...valid, offer: '' })).toBeNull()
  })
})

describe('maskPhone', () => {
  it('shows only the last two digits', () => {
    expect(maskPhone('+223 00 00 00 01')).toBe('•• •• •• 01')
    expect(maskPhone('12')).toBe('••')
  })
})

describe('parseRecallRequest', () => {
  const patientId = '11111111-1111-4111-8111-111111111111'

  it('reads the patients and what each is due for', () => {
    expect(
      parseRecallRequest({
        recalls: [
          { patientId, dueCode: 'cpn:22222222-2222-4222-8222-222222222222' },
          { patientId, dueCode: 'vax:PENTA:2' },
        ],
      }),
    ).toEqual([
      { patientId, dueCode: 'cpn:22222222-2222-4222-8222-222222222222' },
      { patientId, dueCode: 'vax:PENTA:2' },
    ])
  })

  it('refuses nothing to send, too many at once, a repeated item, a malformed id or key', () => {
    expect(parseRecallRequest({ recalls: [] })).toBeNull()
    expect(
      parseRecallRequest({
        recalls: Array.from({ length: RECALLS_PER_REQUEST + 1 }, (_, i) => ({
          patientId,
          dueCode: `vax:X:${i}`,
        })),
      }),
    ).toBeNull()
    expect(
      parseRecallRequest({
        recalls: [
          { patientId, dueCode: 'vax:X:1' },
          { patientId, dueCode: 'vax:X:1' },
        ],
      }),
    ).toBeNull()
    expect(parseRecallRequest({ recalls: [{ patientId: 'p1', dueCode: 'vax:X:1' }] })).toBeNull()
    expect(parseRecallRequest({ recalls: [{ patientId, dueCode: 'call me' }] })).toBeNull()
    expect(parseRecallRequest([])).toBeNull()
  })
})
