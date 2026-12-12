# 0014. A workplace is confirmed by the account it names

- Date: 2026-12-12
- Status: Accepted

## Context

A person has one account across establishments. Two things hang from it for a clinician: the
establishments they enter from it, and what patients open to them. A patient opens another
establishment to a clinician's account, and the clinician reads it from wherever they work.

That "wherever they work" is a link between the person's account and one account of the
establishment. The question is whose word makes it: an establishment can answer for its own
accounts, not for an account that other establishments and patients rely on.

## Decision

The establishment names the account, and the account's holder confirms, from their own account and
with its password. Until then the link is `invited` (migration 014) and opens nothing: no entry from
the account, no shared record, no access request. The holder can decline, and can leave a workplace
they had confirmed.

When somebody other than the person sets the password of the linked establishment account, the link
waits for a new confirmation: that password is known to somebody else.

Links made before this decision wait for a confirmation too. Signing in at the establishment with
its own username never depends on the link.

The establishment's journal names the member of staff who made the link, then the person who
confirmed, declined or left.

## Alternatives not taken

- **Ask the patient again for each new workplace.** The patient trusts a person, not a list of
  places; a question they cannot judge gets a yes.
- **Tie each grant to the workplace the clinician had on that day.** It is stricter, and it would
  turn a move to another establishment into as many new requests as the clinician has patients. The
  confirmation gives the same protection with one answer.
- **Tell the holder, and let them object.** Silence would open the record.
- **Have the holder type a code given by the establishment.** It proves the same agreement with one
  more secret to carry.

## Consequences

- Adding a clinician takes two people: the establishment's settings say that the link waits.
- After an administrator resets a password, the clinician works as usual at the establishment and
  confirms again before reading what patients opened to them there.
- A patient's record still links on the establishment's word: it shows the patient that
  establishment's own record and opens nothing else.
- An older workstation shows no waiting workplace: the holder answers from an updated one.
