/**
 * Root of every URI this product coins: FHIR code systems, extensions and profiles, identifier
 * systems, and problem types.
 *
 * These URIs are names. They identify a thing in an exported bundle or in an error body and
 * resolve to nothing: no document is published at these addresses, and a reader must not fetch
 * them. The root sits under a host the project controls so that nobody else can coin a clashing
 * name. A bundle already written keeps the root it was written with: changing this value is a
 * change of the interoperability contract (ADR 0013).
 */
export const NAMESPACE_ROOT = 'https://ngsanogo.github.io/kenelafia' as const
