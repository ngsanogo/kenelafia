# 0018. A new facility starts quiet

- Date: 2026-12-12
- Status: Accepted
- Supersedes: 0011

## Context

0011 sold modules, and a facility the platform created was the full consultation practice, patient
account included. A facility that had never saved a booking policy took appointments on the public
page. The rules that colour a measurement or stop a prescription are written in this repository and
have not been signed by a clinician. A private practice opened for a pilot should record the care,
not advise it, and should not take a booking online until someone asks.

## Decision

The mechanism of 0011 stands: explicit flags, a nominative file derived from the record, the agenda
or the portal, a server that refuses a write to a module that is off, and that module's permissions
taken off the workstation session. What a new facility is given changes.

- The console ticks, and a creation that names no modules stores, the pilot practice: record,
  agenda, prescription, reports, billing. The patient account, pharmacy, imaging, analytics and
  research stay off until an operator ticks them.
- A config that still does not say `explicit` keeps the consultation practice of 0011, portal
  included. Nothing already stored is rewritten.
- Online booking is closed until the facility saves a policy that opens it. The directory stays
  unlisted until the facility asks to be listed. A policy already stored with booking open stays
  open. The demonstration facilities open booking themselves; that is not the default.
- The image that ships is built with decision support off (`VITE_DISABLE_CLINICAL_SAFETY` defaults
  to true). It does not show a prescription finding, a threshold on a vital or a visit, or a growth
  band, and it does not write a risk level when an antenatal visit closes. A value that cannot be
  a measurement is still refused. The next date the facility's own calendar proposes is still
  filled in, and a prevention interval counted from a dose just recorded is still shown. A build
  sets the flag to false only together with a clinician's sign-off of the rules that build would
  show. Restoring one family is a later change that stops reading the flag for that family, not a
  checkbox. The development server and the test runner leave the variable unset, so the engine
  still runs there.

Nothing from outside writes into the chart. That door stays unbuilt.

## Alternatives not taken

- Turning the patient account off on every facility that never said `explicit`. That would close
  an account a facility already had, with no migration and no word from it.
- A switch in the facility's settings for each rule. An administrator could turn an unsigned rule
  on.
- Deleting the engines. They stay, tested, so a signed rule can be shown later without being
  rewritten.

## Consequences

A new practice prints a prescription, bills, and keeps an agenda. It does not take an online
booking or open a patient account until the operator ticks them. A workstation built from the
image records the measurements and does not colour them. One built for development still does,
which is how the rules are tested before anyone is shown them.
