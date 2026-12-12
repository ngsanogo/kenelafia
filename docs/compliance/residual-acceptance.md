# Residual risk acceptance (gate §D)

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

A blank form: nobody has signed it. The facility or controller of a deployment signs it for the
residuals that engineering cannot close; a role already written in the second column says who would
have to sign, not that anyone did. Cross-ref [`pre-production-gates.md`](pre-production-gates.md) §D
and [`dpia.md`](dpia.md).

| Residual | Accepted by (name / role) | Date | Comment |
| --- | --- | --- | --- |
| Host is a trusted processor (SYNC_PAYLOAD_SECRET reads all tenants) — R1 | | | |
| Decision support left off (the image default), or turned on after sign-off | Medical director | | |
| Charts shared across the facility (no caseload) | | | |
| RustFS 1.x on the health path (keep / replace decision) | | | |
| Secrets in process environment (mode 600 + FDE required on host) | | | |
| Erasure vs encrypted backups (ledger must be re-applied after every restore) | | | |
| Drug–interaction list is a curated subset (silence ≠ safe) | Medical director | | |
| Bus factor / second maintainer plan | | | |

**RustFS decision (circle one):** keep with pin + review cadence · replace before go-live  
Replacement target / ticket: ________

**CDS path (circle one):** left off (the image default) · pack signed under a production anchor and the build shows the rules  
Ceremony or build flag evidence: ________
