# Legal / DPA hand-off (gate A + C)

> **Status: unsigned draft.** Written by the project's maintainer as engineering preparation. It is
> not legal advice, has not been reviewed by counsel or a data-protection officer, and does not state
> that any law is met. The operator of a deployment redoes it with its own advisers before any real
> patient data.

What the operator of a deployment hands to its counsel. Counsel fills these documents; engineering
does not tick gate C, and nobody has ticked it.

## Documents to complete

| Document | Path | Status |
| --- | --- | --- |
| DPIA §2 necessity & §6 sign-off | [`dpia.md`](dpia.md) | TODO (legal) |
| Records of processing (RoPA) | [`records-of-processing.md`](records-of-processing.md) | draft |
| Processor agreement | see RoPA § processor | unsigned |
| Intended use / destination | [`destination-usage.md`](destination-usage.md) | draft, no classification made |
| Retention windows | [`retention-policy.md`](retention-policy.md) | counsel answers → env |
| Breach procedure + tabletop | [`data-breach-procedure.md`](data-breach-procedure.md) | draft, never exercised |
| Public/staff legal copy + `LEGAL_*` | product `/legal/*` | engineering copy, not reviewed |
| Research / OMOP | stay **off** until counsel closes R7/R13 | open |

## Residual DPIA rows needing counsel

- **R1** trusted processor / multi-tenant blast radius — must appear in the DPA
- **R7** re-identification via exact birth year on exports
- **R13** OMOP + `OMOP_PSEUDONYM_SECRET` re-link risk

## Notices

What ships at `/legal/*` and in the staff notice is engineering copy that no counsel has read. Before
go-live the operator confirms that those pages, and the `LEGAL_*` values, carry text its counsel
approved for privacy, terms and the staff notice.
