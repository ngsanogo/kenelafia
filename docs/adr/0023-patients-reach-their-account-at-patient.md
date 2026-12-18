# 0023. Patients reach their account at `/patient`

- Date: 2026-12-18
- Status: Accepted
- Supersedes: 0003, for the account's address only

## Context

0003 put the person account under the clinical app, at `/pro/compte`, to share its code with the
clinical shell. Patients read that address: a patient signing in to their appointments saw « pro »
in it, on every link from the public pages. The owner asked for one address per audience: `/pro/`
for professionals, `/patient` for patients.

## Decision

The public pages, the booking and every patient-facing mention send a patient to `/patient`. It
serves the same document and the same screen as `/pro/compte`, which stays the address staff reach
from the clinical app. `/compte` and `/patient/` redirect to `/patient`. The clinical service worker
keeps its `/pro/` scope and never controls `/patient`.

## Alternatives not taken

- **Move the account into the patient bundle.** The entry into a facility hands the session to the
  clinical shell in memory, on the same page; splitting it would add a second hand-off for no gain
  a patient can see.
- **Two sub-domains (`pro.` and the main one).** Each app would get its own storage and cookies,
  which is the stronger isolation, but it needs a second host name, cross-origin API calls and new
  cookie rules. Worth weighing before the first real patient, not for an address.
- **Only `/patient`, dropping `/pro/compte`.** Staff confirm their workplaces from the account;
  sending them to a « patient » address from the clinical app would read as wrong to them.

## Consequences

- nginx and Vite serve the clinical `index.html` at `/patient` as well as under `/pro/`.
- `isAccountPath` recognises both addresses; links built for patients use `patientAccountHref()`.
- A bookmark of `/compte` or `#/compte` on a public page lands on `/patient`.
