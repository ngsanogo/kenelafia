# 0001. An account ends on a day

- Date: 2026-11-29
- Status: Accepted

## Context

Facilities take on people for a set time: interns, locums, a mission team, a replacement during
leave. Until now their account stayed open until someone remembered to deactivate it, and an open
account of someone who has left is the commonest way into a health record. Least privilege asks
that access end when the need does, without relying on memory.

## Decision

An account may carry a last day, `User.accessEndsOn`: a calendar day on the facility's wall clock,
inclusive. From the next day the server refuses the person at every door (sign-in, session renewal,
sync push and pull) with `auth.user_access_ended`, and each workstation refuses their local and
offline sign-in. The day is a privileged field (`user:manage`): a person cannot push their own date
further. It is mirrored on `facility_users.access_ends_on` by the sync apply, and listed in the
entitlement export. The person is told within the last week, and the administrator sees each
account's day in Users.

The day is checked live at each door rather than turned into a deactivation by a job: moving the day
ahead gives the access back with the same password and the same key, which is the common case (an
internship extended by a week).

## Alternatives not taken

- **Deactivate the account at the end, by a scheduled job.** Reuses one mechanism, but the server
  would have to author a `User` tombstone itself, and every extension would mean a reactivation
  with a new password, since deactivation removes the person's key from the vault.
- **An end on a role grant instead of the account.** Fits a person who keeps working with fewer
  rights; nobody asked for it yet, and an account end covers the temporary-staff case alone.
- **An instant rather than a day.** Precise, but nobody thinks of a placement as ending at 17:42,
  and a day avoids carrying a zone in the record.

## Consequences

- The day reads the facility's zone (`SiteConfig.timeZone`); a facility that has set none is read
  in UTC by the server and in the workstation's own zone by the workstation, at most a few hours
  apart around midnight.
- The person's key stays in the facility's vault after the end. The workstation refuses to unlock
  it, but someone who knows their password and can run code in the page of a facility workstation
  could still open the local copy offline. For a departure on bad terms, deactivate: that removes
  the key.
- A workstation whose copy of the record is stale may refuse an offline sign-in the administrator
  has since allowed; online, the server is asked and its answer wins.
