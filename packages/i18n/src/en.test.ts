import { describe, expect, it } from 'vitest'
import { fr, type Strings } from './fr'
import { en } from './en'

/**
 * What this test covers: the English bundle must not LIE.
 *
 * `en.ts` is an explicit literal, not a clone of `fr` with patches: a clone would drop keys whose
 * value is a FUNCTION, and would satisfy the `Strings` type regardless of how much was actually
 * translated — a key left untranslated renders FRENCH underneath the English, with no compile error
 * and no failing test. This test closes that second failure mode.
 *
 * The sweep DESCENDS into nested objects (`prescription.routes`, `login.facilityErrors`,
 * `attachments.categories`): unlike functions, a nested map SURVIVES a JSON clone, so it would
 * render in French without anything breaking, and a shallow sweep would never see it.
 */

type Rec = Record<string, unknown>

/**
 * Keys whose value is LEGITIMATELY identical in French and in English.
 * Rule for adding one: the word must genuinely be the same in both languages (proper noun,
 * international term, acronym). If you hesitate, it isn't one — translate it.
 */
const IDENTICAL_ON_PURPOSE = new Set<string>([
  // Proper noun.
  'app.name', // Kéné Lafia

  // Words spelled the same in both languages.
  'agendaSetup.actionsColumn', // Actions
  'recordKinds.Patient', // Patient
  'recordKinds.Observation', // Observation
  'recordKinds.Session', // Session
  'sync.reviewEntity', // two names side by side
  'sync.serverCount', // a name and a number
  'helpCentre.supportEmail', // E-mail
  'helpCentre.supportWhatsapp', // WhatsApp (a product name)
  'helpCentre.assistant.title', // Assistant — same word in both
  'helpCentre.assistant.assistant', // Assistant — speaker label, same word in both
  'platform.welcome.supportWhatsapp', // WhatsApp (a product name)
  'settings.subscription.whatsapp', // WhatsApp (a product name)
  'platform.plans.colModules', // Options
  'platform.plans.colActions', // Actions
  'platform.plans.none', // — (an empty cell)
  'agendaSetup.paymentMobileMoney', // Mobile money — the name the service goes by in both
  'specialty.nutrition', // Nutrition
  'booking.attachCode', // Code {code} — the booking's confirmation code, the same word in both
  'sms.journalTitle', // Journal
  'sms.journalWhen', // Date
  'sms.kind.confirmation', // Confirmation
  'ecosystem.relationship.parent', // Parent — the same word in both
  'nav.patients', // Patients
  'nav.prescription', // Prescription
  'appointmentType.consultation', // Consultation (identical word in both languages)
  'patient.allergies', // Allergies
  'allergy.panelTitle', // Allergies
  'procedures.notesLabel', // Notes
  'procedures.categoryDiagnostic', // Diagnostic
  'immunization.carnetDateCol', // Date — identical word in both languages
  'summary.vitalSpo2', // SpO₂ — clinical abbreviation, identical glyph
  'summary.lastVisitConclusion', // Conclusion
  'documents.sectionPatient', // Patient — the masculine heading of a printed report
  'encounter.openVisitDetail', // a punctuation template around three values
  'pharmacy.form.injectable', // injectable — the dose form, same word
  'pharmacy.form.solution', // solution — the dose form, same word
  'patient.tabDocuments', // Documents
  'pregnancy.careKindAdmin', // Admin
  // Antenatal register columns: printed headers that are the same token in both
  // languages — a place name, an obstetric abbreviation, a chemical symbol.
  'register.colVillage', // Village
  'register.colGravidaPara', // G/P — gravida / para
  'register.colHb', // Hb — haemoglobin
  'carnet.sectionIdentity', // Identification
  'attachments.title', // Documents
  'patientSummaryDocument.dose', // dose {n} — a vaccine dose, the same word in both
  'appointment.date', // Date
  'dashboard.colPatient', // Patient — the home register's column header
  'dashboard.colAction', // Action — the home register's (screen-reader) column header
  'documents.encounterDate', // Date
  'documents.encounterType', // Type
  'patient.identifierSystem', // Type
  'common.notifications', // Notifications — the region's name, the same word in both
  'privacy.legalCookies', // Cookies — same word in both
  // Shortcut letters: T (aujourd'hui / today) and N (nouveau / new) happen to match.
  'agenda.keyToday', // T
  'agenda.keyNew', // N
  'agenda.colPatient', // Patient — a table column head
  'platform.console.colActions', // Actions — a table column head
  'platform.console.documentsColKind', // Type — a table column head
  'settings.usersActions', // Actions — a table column head
  // Design-system gallery: specimens and units that read the same in both languages.
  'designGallery.swatchSample', // Aa — a type specimen
  'designGallery.typeRoles.sm', // Interface
  'designGallery.px', // {n} px
  'designGallery.motionDuration', // {ms} ms
  'designGallery.states.focus', // Focus
  'designGallery.colPatient', // Patient
  'designGallery.toastTitle', // Notification
  'designGallery.tabDocuments', // Documents
  'designGallery.kbdNewKey', // N — the shortcut letter
  // Register column headers and statuses of the patient record.
  'common.columnDate', // Date
  'common.columnActions', // Actions
  'programs.colProgram', // Programme (en-GB spelling)
  'allergy.statusActive', // Active
  'allergy.statusInactive', // Inactive
  'billing.tariffCode', // Code
  'billing.tariffCodePlaceholder', // CONSULT-GEN — a tariff code, not prose
  'home.durabilityDuration', // ({ms} ms) — a number and the SI unit symbol
  'activity.belowFloor', // < {floor} — a comparison sign and a number, no word to translate
  // Form-field placeholders that are format EXAMPLES, not prose — identical across locales because
  // the shape they illustrate does not change with the UI language.
  'patient.phonePlaceholder', // 00 00 11 22 — a phone-format example, a number nobody holds
  'patient.birthYearPlaceholder', // 1994 — a birth-year example
  'patient.agePlaceholder', // 28 — an age example
  'reidentify.pseudonymPlaceholder', // PSN-XXXX-XXXX — the pseudonym format
  'integrations.webhookUrlPlaceholder', // https://example.org/kenelafia — an address example, on a reserved host
  'documents.signature', // Signature
  'documents.sectionNarrative', // Conclusion
  'settings.policyEdit', // Exceptions
  'settings.policyActiveBadge', // Exceptions
  'settings.auditActions.export', // Export
  'settings.auditPrintKinds.document', // document — identical word
  'settings.accessAttestation.filterAction', // Action — identical word
  'settings.accessAttestation.filterActionPlaceholder', // view-record — action-code example
  'settings.accessAttestation.filterTargetPlaceholder', // uuid… — id-format example
  'shortcuts.commandPaletteMod', // ⌘ — the modifier glyph
  'shortcuts.commandPaletteKey', // K — the key letter
  'commandPalette.groupActions', // Actions — identical word
  'allergy.notesLabel', // Notes
  'pregnancy.deliveryNotes', // Notes / complications
  'prescription.instructions', // Instructions
  'prescription.patientLabel', // Patient
  'reidentify.foundName', // Patient
  'common.date', // Date — register column head
  'common.patient', // Patient — register column head
  'common.actions', // Actions — register column head
  'billing.selectPatient', // Patient
  'billing.total', // Total
  'home.metaSite', // Site
  'activity.belowFloor', // < {floor} (a comparison, identical in both languages)
  'imaging.conclusion', // Conclusion (identical word in both languages)
  'prescription.dose.times', // × — a multiplication sign
  'prescription.dose.unitMg', // mg — SI symbol
  'prescription.dose.unitMl', // mL — SI symbol
  'prescription.dose.composedDosage', // {amount} {unit} — placeholders only
  'summary.externalWithSource', // {label} ({source})
  'prescription.dose.units.capsule.one', // capsule — same word in both languages
  'imaging.images', // Images / photos (identical token in both languages)
  'delivery.notes', // Notes
  'delivery.apgar1', // Apgar 1 min — clinical acronym
  'delivery.apgar5',
  'delivery.apgar10',
  'delivery.apgarSummary',
  'delivery.complications', // Complications — same clinical noun in both languages
  'cohort.allergens', // Allergies — same clinical noun in both languages
  'prescription.colSeal', // Signature — same noun in both languages

  // Geographic terms identical in both languages (dwelling geolocation).
  'patient.dwellingLatitude', // Latitude
  'patient.dwellingLongitude', // Longitude
  'patient.dwellingAltitude', // Altitude (m)
  'settings.siteLatitude', // Latitude
  'settings.siteLongitude', // Longitude

  // Administrative / clinical acronyms kept as-is — translating them would betray the meaning.
  'patient.commune', // Commune
  'patient.identifierNina', // NINA — a national-identifier acronym in the default catalog, not a word to translate

  // International acronyms: translating them would only hinder the caregiver.
  'prescription.routes.iv', // IV
  'prescription.routes.im', // IM
  'prescription.routes.sc', // SC

  // Brands and product terms.
  'billing.methodMobileMoney', // Mobile money

  // Nothing to translate: templates, examples, punctuation.
  'prescription.safetyInteraction', // {medication} + {other} — {risk} (the risk text comes from signed data)
  'documents.signedAtBy', // {date} · {role}
  'billing.cashQueuePatients', // {n} patient(s)
  'billing.balancesSummary', // {patients} patient(s) · {total}
  'billing.financialOutstandingSummary', // {patients} patient(s) · {total}
  'billing.bordereauxOpen', // Bordereaux — same loanword in both languages
  'billing.bordereauxColDate', // Date
  'activity.averageWaitNone', // —
  'activity.averageWaitValue', // {minutes} min
  'prescription.routeNone', // —
  'login.recoveryKeyPlaceholder', // XXXX-XXXX-XXXX-…
  'enrollment.codePrefixPlaceholder', // CSK
  'enrollment.usernamePlaceholder', // atraore
  'enrollment.userNamePlaceholder', // Dr. Awa Traoré — a local-looking example name for the enrollment UI
])

/**
 * A key path as SEGMENTS, never as a dotted string.
 *
 * Keys may themselves contain dots — RFC 9457 problem codes such as
 * `auth.invalid_credentials` are used verbatim as i18n keys. Joining to a
 * dotted string and splitting it again to look the value up is ambiguous:
 * `login.facilityErrors['auth.invalid_credentials']` and
 * `login.facilityErrors.auth.invalid_credentials` collapse to the same string,
 * and every problem-code translation resolves to undefined. Segments keep the
 * structure the object actually has; joining happens for DISPLAY only.
 */
type KeyPath = string[]

/** Paths of every string-valued key, nested ones included. */
function stringKeyPaths(node: unknown, prefix: KeyPath = []): KeyPath[] {
  if (!node || typeof node !== 'object') return []
  const out: KeyPath[] = []
  for (const [key, v] of Object.entries(node as Rec)) {
    const path = [...prefix, key]
    if (typeof v === 'string') out.push(path)
    else if (v && typeof v === 'object') out.push(...stringKeyPaths(v, path))
  }
  return out
}

/** Same, for function-valued keys. */
function functionKeyPaths(node: unknown, prefix: KeyPath = []): KeyPath[] {
  if (!node || typeof node !== 'object') return []
  const out: KeyPath[] = []
  for (const [key, v] of Object.entries(node as Rec)) {
    const path = [...prefix, key]
    if (typeof v === 'function') out.push(path)
    else if (v && typeof v === 'object') out.push(...functionKeyPaths(v, path))
  }
  return out
}

function resolve(bundle: Strings, path: KeyPath): unknown {
  return path.reduce<unknown>((acc, k) => (acc as Rec)?.[k], bundle)
}

/** For humans and for the allow-list only — never fed back to `resolve`. */
function display(path: KeyPath): string {
  return path.join('.')
}

describe('English bundle — function-key parity', () => {
  const paths = functionKeyPaths(fr)

  it('the sweep really does find function keys (the test guards against itself)', () => {
    // If the FR bundle changed shape, an empty sweep would turn this test green for nothing.
    expect(paths.length).toBeGreaterThanOrEqual(5)
    expect(paths.map(display)).toContain('sync.syncDone')
    expect(paths.map(display)).toContain('appointment.conflictTitle')
  })

  it('EVERY function key in French is a function in English too', () => {
    for (const path of paths) {
      expect(typeof resolve(en, path), `en.${display(path)} must be a function`).toBe('function')
    }
  })

  it('the English sync templates do render their counters', () => {
    expect(en.sync.syncDone(1, 0, 0, 2, 3)).toContain('2') // received
    expect(en.sync.syncPullOnly(2, 3)).toBeTypeOf('string')
  })

  it('the conflict warning agrees in number (1 appointment / N appointments)', () => {
    expect(fr.appointment.conflictTitle(1)).toContain('1 rendez-vous')
    expect(fr.appointment.conflictTitle(3)).toContain('3 rendez-vous')
    expect(en.appointment.conflictTitle(1)).toContain('1 appointment')
    expect(en.appointment.conflictTitle(3)).toContain('3 appointments')
  })
})

describe('English bundle — nothing was left in French', () => {
  const paths = stringKeyPaths(fr)

  it('the sweep covers the whole bundle, nested maps included (it guards against itself)', () => {
    // An empty sweep — or one stripped of its descent — would turn the next test green while seeing nothing.
    expect(paths.length).toBeGreaterThan(1000)
    const shown = paths.map(display)
    expect(shown).toContain('patient.new')
    expect(shown).toContain('billing.title')
    // The nested maps: the class of keys that evaded the guards for longest.
    expect(shown).toContain('prescription.routes.oral')
    expect(shown).toContain('login.facilityErrors.request_failed')
    // A key whose NAME contains dots (RFC 9457 code): the sweep must see it as ONE key,
    // not as an imaginary tree.
    expect(shown).toContain('login.facilityErrors.auth.invalid_credentials')
  })

  it('NO English key was left identical to the French one', () => {
    const untranslated = paths.filter(
      (p) => !IDENTICAL_ON_PURPOSE.has(display(p)) && resolve(en, p) === resolve(fr, p),
    )
    expect(
      untranslated.map(display),
      `These keys are still French underneath the English. Translate them in en.ts, or — if the word ` +
        `really is identical in both languages — add them to IDENTICAL_ON_PURPOSE:\n` +
        untranslated.map((p) => `  ${display(p)} = ${JSON.stringify(resolve(fr, p))}`).join('\n'),
    ).toEqual([])
  })

  it('the exception list is not used to hide a key that has disappeared', () => {
    // An exception matching no real key is a dead exception: it would sit there covering a hole
    // that no longer exists (or masking a typo).
    const shown = paths.map(display)
    for (const p of IDENTICAL_ON_PURPOSE) {
      expect(shown, `IDENTICAL_ON_PURPOSE lists "${p}", which is absent from the bundle`).toContain(p)
    }
  })
})
