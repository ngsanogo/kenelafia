# Changelog

Notable changes to Kéné Lafia, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each version's full notes are in its
[GitHub Release](https://github.com/ngsanogo/kenelafia/releases).

## [Unreleased]

## [0.1.1] - 2026-12-12

### Added

- A partogram measure entered by mistake can be withdrawn while the labour is open.
- An administrator reads the central audit journal back to its first entry: "Show more" brings the older
  ones. It stopped at the latest fifty and asked to narrow the search.
- Whoever may export a record can export an International Patient Summary instead: problems, allergies,
  current treatments, the ongoing pregnancy and immunisations, as a FHIR document another health
  software can read. An empty list says that nothing is recorded, never that there is nothing. What was
  noted during a sensitive visit stays out, and the dialog says so
  ([profile](docs/fhir/conformance-profile.md#international-patient-summary)).
- A facility counts in the currency chosen when it is created: prices, invoices, receipts, the till,
  the exports, the public page and the FHIR invoice are in it, with its decimals. It is chosen once,
  by the platform operator, and an existing facility stays in CFA francs
  ([ADR 0016](docs/adr/0016-a-facility-counts-in-one-currency.md)).
- A facility writes what its country calls its national identity number (Settings, My facility): that
  kind takes the place of the NINA in patient records, under its name, on the printed card and in FHIR
  (ADR 0017). Update every workstation before writing it: an older one refuses to save such a record.
- An administrator records the professional number of a member of the team (registration with the order
  or the register), their own included: it is printed under their name on prescriptions, certificates,
  letters and reports. Nobody writes their own without that right. A document signed by hand leaves room
  to sign and stamp.

### Changed

- The spreadsheet exports name their currency in the heading of the column (`amountXof`, `amountEur`)
  and write decimals with a comma. The FHIR invoice gives an amount in the currency's main unit, as
  the standard asks; in francs, nothing changes.
- An exception grants a person one of four rights (the till, merging records, exporting a record, the
  research counts), to a role that can use it. The form offers no other; for the rest, change the role
  ([ADR 0015](docs/adr/0015-an-exception-grants-from-a-closed-list.md)). Merging records takes the
  right to read them: the front desk cannot be granted it.
- A clinician confirms, from My account and with their password, each facility that names them as
  its staff, and can decline or leave it. A link opens nothing before that, existing links included,
  and it waits again when somebody else sets the person's password at that facility
  ([ADR 0014](docs/adr/0014-a-workplace-is-confirmed-by-its-holder.md)).
- Closing the till asks for the amount counted. The field was filled in with the expected one, and one
  press recorded as counted a drawer nobody had opened. A payment taken in another window meanwhile is
  expected too.
- Merging two records asks first, names both, and shows where the two forms contradict each other (sex,
  birth date, blood group, phone, a death noted on one alone). One press used to merge them for good.

### Fixed

- Pressing Patients in the menu comes back to the list from an open chart, and the patient at hand
  opens though another chart is on screen.
- Searching a patient by given name and surname finds that person. It listed everybody who has either
  one, the latest first: where a surname is common, the person was past the end of the list and looked
  unregistered. Every word typed now counts, with the year or the date of birth, the phone and the
  record number; a second surname or given name is found too. When nobody has them all, the list says so
  and shows the closest names. Booking, the waiting list and billing show the sex, the age and the
  record number beside each name, and say when other records match.
- Two people who share a surname and a year of birth are no longer taken for one. Registering someone
  proposed most of those who bear the same surname, twins and sisters as a "very strong match", and an
  import left them out as already known: importing again a file taken in with an earlier version brings
  them in. The given name now counts as much as the surname, the full birth date and
  the sex speak for or against, and each proposal says on what the two records agree and differ. An
  import leaves a line out only when a record says the same on every point.
- The patient import reads a file as a spreadsheet writes it. A CSV saved by Excel on Windows lost its
  accents, and the names were recorded without them. Dates written month first and phone numbers
  rounded by the spreadsheet are refused with their line instead of being recorded wrong. The first
  people are shown before anything is created, and the report names every line to look at.
- A request for a copy or an erasure, filed from the patient's account, covers every record the facility
  keeps for that person. It covered one of them only. Requests already closed are worth reading again.
- The lists that ask the desk to call somebody give the number to call, with the sex and the age: the
  follow-ups of the home page, the waiting list and the freed slot showed a name alone. A young child
  behind on vaccinations and without a number shows the mother's. Removing somebody from the waiting
  list asks first, naming them, and says so when it fails.
- The time of a partogram measure follows the clock until someone types one, and cannot be in the future.
  It used to stay at the last measure recorded: with the screen left open, the next one was filed at that
  time, and the table showed it in place of the first. Measures taken at the same time are now all shown,
  those already recorded included.
- The statistics name each clinician and write the days out. They showed the account's identifier and the
  raw date.
- The patient account, every sign-in page and a few panels show their fields and buttons. Filled with the
  colour of what they stand on, "Add a relative" or "Turn on" looked like plain text. "My record" and
  "Delete my account" have a heading of their own.
- The chart's timeline says an imaging request in words ("Radiography — chest"); it showed an internal
  code, after the body site.
- The partogram refuses a dilation outside 0 to 10 cm, a descent outside 0 to 5, and a negative number,
  and asks for confirmation of a fetal heart rate outside 50 to 240, as a visit does.
- A record opened to a clinician of another facility, and the patient's own account, name every medicine of
  a prescription with its posology, frequency and duration. They named the first one only, above the
  posologies of all. They also show what is taken outside the facility's prescriptions.
- What is typed in a report or a letter the instant its editor opens is kept. On a slow workstation it
  could be wiped, the same in a diagnosis searched by name.
- A form says what is missing, or half written, in the language of the screen. The browser said it in its
  own; so did the buttons that pick a file, and sizes were in English.
- Restoring a backup forgets the file picked before. After a good one, picking a file that could not be
  read left the first one ready to be restored.
- A prescription is said to be ongoing for as long as its course runs, there and in the chart. It read
  "ongoing" years after a five-day course, and "dispensed" on the first day of a treatment handed over
  in full.
- A visit opens its fields once the band above them shows the patient's allergies and problems. The band
  used to arrive after the form and move the page: a list of diagnoses just opened closed again, and
  what was typed in it was lost.
- The central audit journal, the conflicts to settle and the sync counts call a record by its name
  ("Prescription", "Appointment"); they showed internal codes, and a conflict its date as the server
  writes it. The preview of a text message shows a confirmation code where it left a blank.
- Every date field writes the day in words under it. A browser reads `04/12` in the order of its own
  language, whatever the language of the page: in an English one it is 12 April, and nothing said so.
- A visit, a death or a delivery closing a pregnancy can no longer be dated after today. What a date
  field refuses is said in the language of the product, not of the browser.
- What is printed reads as a person writes it. The certificate named the signatory's job by its code and
  wrote its dates as `2026-12-04`; the antenatal booklet headed a visit of 12 April `04-12`; a measure
  had a dot where the form takes a comma. The vaccination booklet now gives the year of every dose, and
  its print is journalled with the record it is about. The English interface no longer shows French
  words in the follow-up table.
- The prescription says the sex, the birth date and the age of the patient.
- A prescription printed again after its prescriber has left still names them, and the report of a
  visit names whoever saw the patient: it named the person printing it.
- A birth date known by its year, or by an estimated age, is never printed as a day nobody gave. An
  estimated age is kept as the year it points to ("about 1993"): the age as typed was shown for years.
- The antenatal register gives the age at the visit, not on the day it is printed.
- A number typed with a comma or with a dot is the same number, whatever the language of the browser,
  and what cannot be read stays on screen with the reason instead of being taken without the mark:
  `37,5` was recorded as 375 where the browser speaks English, and `37.5` as 375 where it speaks
  French. The visit form's bounds question such a temperature, not every measure: where a browser's
  language is not the interface's, look at the weights, haemoglobins and other decimals recorded
  before this version.
- A numeric field no longer changes on its own: out of bounds, the value is refused and no longer
  brought back to the nearest bound (an Apgar of 11 became 10); the mouse wheel and the arrows do
  nothing; the price of a free invoice line is no longer rounded to the hundred (2 325 became 2 300);
  an initial stock typed `1 000` is a thousand, and was none.
- The Help screen speaks only of what the facility runs: without the till, the pharmacy or the
  calendar, it no longer explains their screens. It says how to start a visit without an appointment.
- A reminder asks the chart again when it leaves: it stays back when the patient withdrew their consent
  since it was planned, and goes to the number corrected since. Where two records were merged, the
  decisions noted on both are read together, the latest counts, and the text goes to the number of the
  record that stays: a refusal noted there did not stop the texts of a visit booked on the duplicate.
- The patient's account, a record opened to another facility and the account's appointments follow the
  facility's merges: they show what was done before and after, and the chart that stays still knows the
  patient's account. Linked to a duplicate, they stopped at the merge. Where two accounts hold the
  merged records, each keeps to its own.
- An account linked to two records of one facility can open that facility to a clinician, and detaching
  it closes the accesses it had opened. The first was refused; the second answered an error.
- The patient's account, and the record a patient opens to a clinician of another facility, say the
  allergies known at each facility, ahead of what was done there: recorded ones with their reaction,
  and those written on the form as free text, marked as such. They said none, with nothing to show it.
  An allergy recorded during a sensitive visit stays at its facility, like the visit.
- The antenatal register shows the latest haemoglobin and HIV result of the pregnancy it lists. It
  took one at random among all the woman ever had, earlier pregnancies and entries marked as errors
  included. It also lists her visits in their order, and gives the pregnancy they followed and its term
  at the last of them, where a register printed later showed the pregnancy and the term of that day.
- The windows where an appointment is booked and moved have their background back, scroll on a low screen
  and are named for a screen reader.
- The number of appointments of a series is taken as typed and refused outside 1 to 60. Typing 12 over an
  emptied field booked 60.
- The activity report counts the screenings, anaemias and referrals of the period, where it counted
  those of any year for the women seen this month.
- The activity report counts a person once, whichever of their merged records a visit was noted on, and
  the antenatal register lists the visits noted on both, where it left out the duplicate's. A refusal
  to appear in the reports, or a decision on research, noted on one of them holds for both, and the
  latest counts: the visits noted on the duplicate were still reported.
  Nobody is called back about a visit booked on the duplicate of a patient who died or is followed no
  more.
- What was noted on a duplicate before a merge (an appointment, a prescription, an exam, an invoice, a
  labour) names the patient again wherever it is listed, opens the record that stays and can be acted
  on. It showed a piece of an internal number, opened an empty chart, and its visit or its renewal
  would not start. Revising such a prescription checks the allergies of the record that stays, and
  billing such a visit applies its cover.
- Recalling a lot names the patients who received it, where it named only those still waiting at the
  pharmacy.
- The retention sweep keeps a merged duplicate for as long as the record that absorbed it. It used to
  strip it like a deleted patient: once past the window, every workstation dropped the link, and the
  duplicate's visits and allergies left the chart of the record that stays.
- Merging two records keeps what only the duplicate's form said: phone, address, whom to call, the
  trusted person, coverage, mother, household, notes. They fill what the form of the record that stays
  leaves blank, and never replace what it says. They disappeared from every screen, with nothing said
  before the merge, which now also shows two forms that name another person to call or another cover.
  A merge already done is not redone.
- Merging two records keeps the allergies, the history, the advance directives and the blood group
  written on the duplicate's form: they join those of the record that stays. They used to disappear
  from every screen. A merge already done is not redone.
- Someone granted the right to export a record by an exception can export it. The button was offered and
  the export refused.
- A record that absorbed a duplicate is exported whole. The visits, prescriptions and reports noted on
  the duplicate were left out, and an allergy noted there made the export fail.
- The FHIR read API answers for a record that absorbed a duplicate with everything noted on both, under
  the surviving patient. A search used to leave out the duplicate's allergies, visits and
  prescriptions.
- The FHIR read API carries the allergy the record holds only as free text. A search for the allergies
  of such a patient answered an empty list, which reads as none.
- The patient export and the FHIR read API give a birth date as precisely as it is known: a year stays
  a year, where it left as 1 July of that year. The export also carries the allergy the record holds
  only as free text, and the code of the others.
- A medicine handed over before its prescription was cancelled stays at the till until it is billed.
  It used to leave the queue with the prescription.
- The band that names the patient lists every allergy, where it stopped at three without saying so, and
  keeps the one typed as free text beside the coded ones. It follows what is written on the same
  screen: an allergy noted during the visit shows at once. Opening another patient's chart never shows
  the previous one's allergies while it loads.
- A referral letter carries the allergy the record holds only as free text. It used to leave it out.
- The prescription form names the patient's allergies, and says when one is free text that no medicine
  is checked against.
- A treatment the pharmacy has handed over in full stays a current treatment until its course ends:
  the interaction check, the chart summary, the reconciliation and referral letters no longer drop it.
- A facility that runs the record without the agenda can finish a visit that carries a next date,
  and its charts no longer offer appointments.
- Dispensing a prescription line proposes a stock item only when one carries the prescribed label. It
  used to fall back on the first item of the shelf, a different medicine.
- Someone who may dispense but not prescribe can hand over a prescription. The stock used to leave the
  shelf and the screen then reported a failure, so a second try could take it out twice.
- On a desk-sized screen the band that names the patient sticks to the top of the page. It kept room
  for a bar that is only there on a tablet or a phone, and covered the title below it.
- Booking online keeps in view what it moves to. The band at the top of the page covered the refused
  field, the title of the next step and the confirmation code. A message under a field goes as soon as the
  field is filled in.
- The platform console keeps the actions on a facility in view on a laptop screen. Below 1440 pixels they
  were past its edge, and renaming a facility opened a form half off the screen.
- The export of the central audit journal says when it stops at the latest 10,000 entries. The file was
  cut without a word. Closing its password prompt no longer takes the journal off the screen.

### Security

- The first administrator of a facility signs in with the password they last chose, and with the
  role they hold now. The password they were given when the facility was created stops working as
  soon as they change it.
- The export of a whole record leaves sensitive visits out, and what was noted during them, when the
  person who exports may not open them. The dialog says so before the export.
- Lifting the mark of a sensitive visit takes the right to open sensitive visits, on the workstation
  and on the server. Putting the mark still takes only the right to write the visit.
- Creating and changing accounts, and the facility's synchronisation counters, follow the person's
  exceptions too: an administrator whose right was withdrawn keeps only their own account.
- Adding or removing a passkey, and setting up an authenticator app, asks for the second factor the
  person already holds: a code of the app, or the passkey. Adding and removing a passkey is written to
  the access journal, and the last second factor stays while the facility requires one.

## [0.1.0] - 2026-12-11

The first public version, under the [MIT License](LICENSE). It is published for development and
evaluation on synthetic data only: not a medical device, not for real patients (see the
[README](README.md)).

### Added

- The electronic health record for ambulatory consultation: the chart, the agenda and online
  booking, the patient account, prescription, reports, billing, pharmacy, imaging, analytics and
  research, each a module the platform operator turns on per facility.
- The workstation app (PWA) that keeps working through network cuts and keeps what it saved
  through a power cut, and the sync API it talks to, with PostgreSQL row-level security per
  facility.
- Exports: FHIR R4 read and export, a pseudonymised OMOP CDM export, and the analytics project.
- Container images, the stack that runs them, backup and restore scripts with a restore drill.

### Known limits

- Diagnoses carry the project's own codes. No ICD-10 code ships; an operator who holds the right to
  use ICD-10 adds codes through the coding pack ([ADR 0012](docs/adr/0012-third-party-terminologies.md)).
- The clinical content and medical logic are drafts that no clinician has signed off
  ([docs/medical-logic-registry.md](docs/medical-logic-registry.md)).

[Unreleased]: https://github.com/ngsanogo/kenelafia/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/ngsanogo/kenelafia/releases/tag/v0.1.1
[0.1.0]: https://github.com/ngsanogo/kenelafia/releases/tag/v0.1.0
