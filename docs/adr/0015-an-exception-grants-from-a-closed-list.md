# 0015. An exception grants from a closed list, and the server honours it

- Date: 2026-12-12
- Status: Accepted

## Context

An administrator can make an exception for one person (`UserPolicy`): grant a right their role does
not carry, or withdraw one it does. The workstation applied both. The server applied the withdrawals
to the kinds of record a person reads and writes, and ignored the grants on purpose, so that the role
stayed the ceiling.

The two rules did not meet:

- a nurse given the till for a colleague's leave collected payments all day; the server set each one
  aside as `forbidden_role`, a final refusal, and the receipts stayed on one computer;
- the form offered grants that no one honoured (exporting a cohort), and others that cannot be used
  (the pharmacy to a cashier, who may not read a prescription);
- a withdrawal did not reach the fields that take a senior right (co-signing, reversing a payment,
  changing an account), which were judged on the role.

## Decision

One function, `effectivePermissionsFor` (`packages/api-contract/src/rbac.ts`), says what a person may
do, on the workstation and on the server.

- **An exception may grant four rights** (`GRANTABLE_PERMISSIONS`), each only to someone who holds the
  right it builds on once the withdrawals are applied:

  | Granted                              | Builds on        |
  | ------------------------------------ | ---------------- |
  | the till (`billing:manage`)          | `billing:read`   |
  | merging records (`patient:merge`)    | `clinical:write` |
  | exporting a record (`data:export`)   | `clinical:write` |
  | the research counts (`research:read`) | `clinical:write` |

- Any other grant has no effect, on either side. The role is the way: account and access
  administration, clinical writing, the research family, the machine surfaces, the reversal of a
  payment. No grantable right opens a privileged field (`PRIVILEGED_FIELD_RULES`), and no grant opens
  a kind of record for reading.
- **A withdrawal applies everywhere**, privileged fields included, and wins over a grant.
- The server reads the exceptions from the stored `UserPolicy`, which only a holder of `user:manage`
  can have written, on a push and on a replay. It reads them afresh on each request. A module the
  facility does not run refuses the record whatever the exception says.
- The form offers "Grant" only where it would have an effect.

## Alternatives not taken

- **Withdrawals only, grants removed.** The simplest rule, and the till could then not be lent
  without changing someone's job, which takes their clinical rights away.
- **Every grant honoured by the server, less a list of refusals.** A right added to the product would
  be grantable until someone thought of refusing it. A closed list fails the other way.
- **The research counts for an account that reads no record.** Its workstation receives only what its
  role may read, so its counts would be short without saying so.
- **Merging for the front desk.** A merge carries the allergies, the history and the blood group that
  only the duplicate's form held. The workstation of someone who may not read the record never
  receives them: the merge would leave them behind without saying so.
- **Prescribing and the pharmacy on the list.** Every clinical role holds both, and the others may not
  read what they act on.

## Consequences

- A grant made earlier for a right outside the list stops having an effect on the workstation, where
  alone it had one. The form shows the right as the role leaves it, and the next save drops the grant.
- Changes already set aside as `forbidden_role` stay so: the refusal is final.
- A workstation not yet updated still offers the old grants; the server refuses what they add, as
  before, except the till.
- A stored policy now decides what someone may write, not only what they may not. The write gate of
  `UserPolicy` (`user:manage`) is what it rests on, and `sync.exceptions.test.ts` holds it.
