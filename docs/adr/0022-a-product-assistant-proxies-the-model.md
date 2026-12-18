# 0022. A product assistant proxies the model

- Date: 2026-12-18
- Status: Accepted

## Context

Staff ask how to use the product. A language model can answer that when one is configured. The
browser must not hold provider URLs or keys, and a chart must not leave the facility toward a model
by accident. Unsigned clinical rules stay off in the shipping image (0018); an assistant that
advised care would look like decision support without a clinician's sign-off.

## Decision

The sync API owns the call to the model. The workstation sends only the chat turns the person typed
and the assistant already answered. The server adds a fixed system prompt: help with Kéné Lafia as
a product, refuse medical advice and refuse to invent chart facts. No patient identifier, visit
note, or other chart field is attached to the request. The operator chooses the provider at boot
(`none`, `ollama`, or a chat-completions HTTP endpoint); unset means off. Logs name the site, the
user, counts and outcome — never the message text.

## Alternatives not taken

- Calling the model from the browser. Keys and the provider URL would sit on every workstation, and
  a future "send this visit" button would be one click away from leaking a chart.
- Feeding the open chart into the prompt. That is a later decision with its own consent, audit and
  provider policy; it is not this door.
- A sellable module flag. Availability is an operator concern (is a model wired?), not a facility
  entitlement for which the chart has a write gate.

## Consequences

Help can show a chat when the server reports the assistant available. Production images stay quiet
until the operator sets a provider. A cloud provider on the path receives only what the person
typed about the product — still personal data of the staff member, never the patient's chart.
