# 0017. A facility names its national identity number

- Date: 2026-12-12
- Status: Accepted

## Context

The kinds of identifier a patient's record takes are a closed list: NINA, identity card, insurance,
programme, record of another facility. Four of them mean the same thing everywhere. The NINA is
Mali's: it was the first kind offered to every facility, with its own shape (fourteen digits and a
letter), and a facility elsewhere had no place for the number its patients carry.

## Decision

A facility writes what its country calls its national number in its configuration
(`SiteConfig.nationalIdName`, "NNI" for instance). It is offered that kind where the others are
offered the NINA. Absent or empty, nothing changes.

- The list stays closed, with one kind more: `national`. Its shape is not checked: we do not know it,
  and a guessed rule refuses real people.
- **The name is written with the number** (`PatientIdentifier.name`). A record read by another
  facility, or after the setting has changed, still says which number it is.
- Numbers already recorded keep their kind. A row that holds a NINA keeps it in its list.
- In FHIR, the name is the `type` of the identifier, and its `system` carries the facility that wrote
  it. Two countries give the same number to two people, and nothing here says which country it is: a
  reader matching on system and value must not take one person for the other.

## Alternatives not taken

- **A list of kinds that each facility edits.** Four kinds out of five need no editing. It would
  bring codes to keep unique, kinds to retire and numbers whose kind no longer exists.
- **A table of countries with the name and shape of each number.** It is ours to keep right, for
  every country, and a wrong shape turns a patient away at the desk.
- **The national URI of each country.** Many publish none. An official one can replace ours later,
  kind by kind.

## Consequences

- A workstation older than this version does not know the kind: it shows such a number without a label
  and refuses to save the form that holds it. A facility updates its workstations before it writes the
  name.
- The same national number recorded by two facilities is not recognised as the same through FHIR.
  Missing a match is the safer error.
