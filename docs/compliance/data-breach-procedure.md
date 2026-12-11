# Personal data breach procedure

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

A procedure for the operator of a deployment to adopt: it counts once it names a responsible person
and the competent authority's contact for that deployment (`TODO (legal)`) and has been exercised
once. It has been exercised by nobody. Vulnerability reports about the code follow `SECURITY.md`;
this page covers breaches of personal data at a deployment, which are its operator's and its
facilities' to handle.

## What counts as a breach

Any accidental or unlawful destruction, loss, alteration, unauthorised disclosure of, or access to,
personal data. Here, for example:

- health data disclosed beyond the processor agreement: to a third party, or an operator access
  outside the agreed purposes (the operator is technically able to read the stored record,
  [`dpia.md`](dpia.md) R1; what it may read is the processor agreement's);
- loss of `S3_SSE_MASTER_KEY` or `BACKUP_ENCRYPT_PASSPHRASE`: an availability breach;
- a stolen or lost workstation with a live session or its unlocked key;
- a secret that reached the forge (gitleaks finds it in the history);
- database access that bypasses row-level security; an off-site copy landing somewhere unintended.

## The clock

It starts when the organisation becomes aware, not when the analysis ends. Many regimes expect the
authority to be notified within about 72 hours when individuals are at risk, and the individuals
without undue delay when the risk is high. Exact delays and thresholds: `TODO (legal)`.

## Steps

1. **Contain**: revoke the session or token, rotate the exposed secret with the operator's generator
   (never by hand), isolate the component. If `SYNC_PAYLOAD_SECRET` is exposed, follow
   [`key-rotation.md`](../runbooks/key-rotation.md): the exposure ends when the re-encryption walk
   exits 0, not when `.env.prod` is edited.
2. **Assess**: which data, how many people, which sensitivity (health data is high), how likely the
   harm. Record when it happened and when you became aware.
3. **Record**: every breach goes in the facility's incident register
   (`GET/POST/PATCH /api/v1/facility/security-incidents`, permission `admin:access`), including the
   ones not notified, with the reasoning. The summary describes the event, never a person or a
   patient; the status only moves forward (open → contained → closed); each step is journalled.
4. **Notify the authority** when local law requires it: `TODO (legal)` authority, contact and form.
5. **Notify the people affected** when the risk is high, in plain language, with what they can do.
6. **Learn**: the root cause, and the test or guard that would have caught it, added.

## Roles — `TODO (legal)`

| Role | Who |
|---|---|
| Breach lead (decides notification) | `TODO` |
| Data-protection contact (advises, contacts the authority) | `TODO (legal)` |
| Technical containment | The operator on call |

## Rehearsal

Run one tabletop on a plausible scenario (a laptop with a live session is stolen) and record its
date here: `TODO`.
