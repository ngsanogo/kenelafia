# 0012. A third-party terminology ships only where its terms allow

- Date: 2026-12-11
- Status: Accepted

## Context

The repository is public under the MIT licence, and a public repository redistributes everything
reachable from its history. Clinical terminologies belong to others (ICD-10 to WHO, LOINC to
Regenstrief, SNOMED CT to SNOMED International), each under its own terms, which the MIT licence
does not reach.

A diagnosis list is commonly keyed on ICD-10: each diagnosis paired with its code, the picker
sectioned by chapter and block titles, the sex a diagnosis applies to read from the code. The
project holds no permission from WHO to redistribute ICD-10, in whole or in part.

## Decision

A third-party code, title or table enters the repository only where the rightsholder's own
published terms allow its redistribution, and `NOTICE` names it with those terms. Where they do
not, the product identifies the concept by its own local code, and an operator who holds the right
adds the third-party codes through a pack the repository ships empty.

For ICD-10:

- No ICD-10 code, chapter, block or title is in the tree. A diagnosis is a local answer code with a
  label of the project's own. The picker groups (`ValueSetDef.groups`) are the project's own, by
  body system and kind of visit. Who an answer is offered to is written on it (`offeredTo`).
- `apps/web/src/clinical/coding-pack.json`, shipped empty, maps `<valueSetId>/<answerCode>` to an
  ICD-10 code. The registry applies it before any reader, so its codes sit inside the signed content
  pack. The pack check (`codingPack.ts`) refuses a malformed pack, a key that names no diagnosis,
  and a catalogue answer that carries an ICD-10 code of its own.
- An export always carries the local code, and an operator's ICD-10 code only once the clinical
  content pack is clinician-approved (`mayDiscloseDiagnosisCodes()`). An OMOP condition without one
  is filed under its local code (`condition_source_value` `DX|<code>`).
- Tests and examples use placeholder codes in `U90`–`U99`.

## Alternatives not taken

- Keeping the codes without their titles, as interoperability identifiers. A selection of codes
  paired with diagnoses is still content taken from the classification, and no term the project
  could read allows its redistribution.
- Seeking a licence for the repository. Whoever deploys the product needs the right to use ICD-10
  in any case, and may hold it through a national edition; a pack lets each operator use the right
  they hold.
- Fetching ICD-10 at install time. It moves the copy to the operator's machine without settling the
  right to use it.

## Consequences

- A distribution without a coding pack has no ICD-10: the problem list shows no code column, the
  SNIS morbidity table says it needs the coding pack, OMOP conditions carry local codes only, and
  the analytics warehouse's `condition_occurrence`, keyed on ICD-10, stays empty.
- A diagnosis keeps one identity, its local code, with or without a pack; adding a pack later
  changes no stored record. A curated problem keeps the ICD-10 code it had when recorded, so one
  recorded before the pack carries none.
- An operator who adds codes re-signs the content pack
  ([`runbooks/clinical-content-ceremony.md`](../runbooks/clinical-content-ceremony.md)) and answers
  for the codes and their licence. The shape check catches a typo, not a wrong code.
- The next terminology follows the same rule: its row in `NOTICE` states the terms read on the
  rightsholder's page, and content without such terms stays out.
