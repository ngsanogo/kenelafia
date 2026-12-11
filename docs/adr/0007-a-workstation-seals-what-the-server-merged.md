# 0007. A workstation seals what the server merged

- Date: 2026-12-01
- Status: Accepted

## Context

A workstation pushes each change with its fields in clear, for the server to merge, and an envelope
(`enc`): the whole record, sealed under the facility key, which the server does not hold. A pull
returned the envelope and a few clear keys, and the workstation read the protected fields from the
envelope. But the server can only replace an envelope whole, by the record's clock, while it merges
the fields one by one. What the workstations read was not what the server had merged:

- **Someone offline.** A workstation that had not received a colleague's correction, then edited
  another field, replaced the envelope: the colleague's phone number was lost on every workstation
  (seen in the app with two workstations).
- **Written first, sent last.** The older edit never reached the envelope.
- **The front desk.** The server rightly refuses the envelope of a role that reads only part of a
  patient's record, so once a clinician had written one, the desk's corrections stayed on the server.
- **Dispensing.** The server keeps the highest dispensed quantity of a prescription line. The
  envelope did not, so a quantity already dispensed could go back down.

The server's copy was right each time.

There was also a gap on the disk. A role that reads only part of a patient's record gets it without
an envelope, and the workstation stored that part as it came: at the front desk, names, phone numbers
and birth dates lay in clear, although the threat model says that every row is sealed.

## Decision

With the numbered pull (ADR 0006), a workstation that holds the facility key asks for the record as
the server merged it (`merged=1`). It seals the protected fields itself, under the facility key,
before anything is written to its disk. The server still applies the role: it withholds what the
role may not read, and a withheld record is stored as it came, never sealed as if it were whole.

- **A push never sends a creation without its fields.** A creation's journal row is sealed in the
  background. Until then it holds only the envelope, and a push at that moment sent the record
  without its name: the server's copy, the only one the front desk gets, had no name either. The
  push now takes the fields from the envelope (`fillCreatePatch`, shared with the repair after a
  power cut), and waits for the facility key if it has to.
- **An incomplete server copy.** It can still hold a record sent that way before. `fieldMeta` names the fields written. If a protected one is missing
  from the server's copy, or if it names none, the server sends the envelope too. The workstation
  takes what was merged first, and fills the gaps from the envelope.
- **The same clock.** The merged record replaces the local one, unless the local one has a change
  still to send: after its own push, a workstation can lack a colleague's edit of another field.
- **Without the key** (a locked session), a sealed kind is pulled as before, by clock, and the
  numbered cursor does not move. The next pull with the key brings the merged records.
- **An envelope that cannot be opened** is stored as it came. Reading that record fails, as before;
  the others still arrive.

Optional on the wire: an older workstation does not ask for it and keeps the envelopes. The push does
not change, and the server still stores envelopes for those workstations.

## What this means for security

The envelope protects a stolen workstation's disk (`threat-model.md`, B1). It still does: no protected
field is written in clear beside an envelope. The merged fields travel under TLS, as they already did
in the other direction, and the server is already the trusted processor that stores and merges them.

It never protected a workstation from the server: a record sent without an envelope was already
accepted as it came. A compromised server can alter what workstations receive, before and after this
decision. What improves: an insider can no longer hide, in an envelope the server cannot read, a value
that a workstation pulling this way would show instead of the one the server holds. The exception is
an incomplete server copy, where the envelope fills the fields the server lacks.

## Alternatives not taken

- **Naming the envelope a change started from, and replaying it on the current one when it is out of
  date.** It keeps the envelopes exact, but it does nothing for the front desk, which cannot make a
  whole one, and it rewrites unsent changes.
- **One envelope per field.** The server could merge them, but every record would have to be sealed
  again, and the fields a person changed would show.
- **Giving the server the facility key.** It would undo what the key is for.

## Consequences

- Each workstation's first numbered pull seals and rewrites the records of the sealed kinds. On a
  slow computer or link it can take a while. It resumes where it stopped.
- That first pull also replaces stale copies. It does not bring back what is missing from the
  server's copy: a record that was sent without its fields stays so for the front desk and the
  exports, while the workstations that receive its envelope show it whole.
- The front desk's workstations now seal what they receive. Their first numbered pull replaces the
  records the server sends again, so the copies in clear go too. Without the facility key, a pull
  still stores that part in clear, until the next pull with the key.
- A workstation that has not been updated can still show an old value, and its own new envelope can
  still reach other workstations that have not been updated.
- This ships with ADR 0006, before any release. A workstation that had already pulled by number
  without it would keep its old copies until each record's next change.
