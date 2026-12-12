# 0016. A facility counts in one currency, chosen when it is created

- Date: 2026-12-12
- Status: Accepted

## Context

Every amount was a whole number of CFA francs: the type of an invoice said `'XOF'`, the screens wrote
FCFA, and a franc has no decimals. A facility that counts in euros could not enter 26,50. The price
lists of the platform's own offers already carried their currency, with its decimals.

A facility's amounts are added up everywhere: a till that closes, a patient's balance, the day's
journal, an insurer's statement. None of these sums means anything across two currencies.

## Decision

A facility has one currency, an ISO 4217 code in its configuration (`SiteConfig.currency`). The
platform operator chooses it when creating the facility, and nobody changes it afterwards. Absent, it
is XOF: that is what every facility created before counts in.

- **An amount stays a whole number of the currency's smallest unit**: 2 650 is 2 650 francs, or
  26,50 €. `money.ts` (`packages/api-contract`) holds the decimals of each currency and does every
  conversion; a screen converts only to show and to read.
- **The stored and exchanged fields keep their names** (`priceXof`, `amountXof`). A workstation may
  be weeks behind: a field renamed is a price it no longer sees.
- An invoice carries its currency, written from the facility's. The public page, the spreadsheet
  exports and the FHIR invoice name it.
- The common price list is in francs. Elsewhere it is loaded with its acts and no price.

## Alternatives not taken

- **A currency the administrator can change.** The amounts already recorded would change their value
  without a line being touched, and a closed till with them. A facility created in the wrong currency
  is created again, before its first invoice.
- **A currency on each price.** Every sum would have to refuse or convert, with a rate and its date,
  for a case nobody has.
- **Decimal numbers in the store.** A cent lost to rounding in a sum is a till that does not balance.
- **The decimals the browser knows.** They differ from one engine to the next, and from ISO 4217 for
  some currencies. The unit of a stored amount cannot depend on who reads it: the table is ours.

## Consequences

- The suffix `Xof` no longer says the currency. The type of the field and `SiteConfig.currency` say
  so.
- A workstation older than this version shows the cents of a facility in euros as francs. Such a
  facility is new, and its workstations with it.
- A patient followed by two facilities in two currencies has two balances. They were already apart:
  an invoice does not leave its facility.
