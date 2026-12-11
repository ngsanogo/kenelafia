# 0013. The product's identifiers live under the project's own host

- Date: 2026-12-11
- Status: Accepted

## Context

The product coins URIs that other systems read: the code systems, extensions, identifier systems
and profiles of its FHIR export and read API, and the `type` of every RFC 9457 problem the API
answers. A receiver stores them and compares them as strings, so they must stay stable and must
belong to nobody else.

A root under a domain name the project does not hold would let whoever registers that name answer
at the addresses the API hands out, or coin clashing names under it.

## Decision

Every URI the product coins sits under `https://ngsanogo.github.io/kenelafia`, the GitHub Pages
host of the project's own account, which nobody else can claim. The root is defined once,
`NAMESPACE_ROOT` in `packages/api-contract/src/namespace.ts`; the FHIR names
(`packages/domain/src/fhir/namespace.ts`) and the problem types (`problems.ts`) are built from it,
and tests pin the value and refuse a coined URI outside it.

These URIs are identifiers, not addresses. Nothing is published at them today, and a receiver must
not fetch them. Publishing documentation there later changes no identifier.

## Alternatives not taken

- A domain registered for the project: a yearly cost and a renewal that, once missed, hands every
  identifier to whoever takes the name next.
- A reserved name such as `example.org`: reserved for documentation; identifiers under it collide
  with everybody's samples.
- `urn:uuid:` or an OID per system: stable, but opaque to a reader and with no owner a receiver
  can recognise.

## Consequences

The namespace stays under the project's control for as long as its account exists. A bundle or an
error body written with one root keeps that root: moving `NAMESPACE_ROOT` changes the
interoperability contract, needs its own record, and breaks every receiver that matches on the
old strings. Renaming or transferring the GitHub account would leave these names behind, so it
needs the same care.
