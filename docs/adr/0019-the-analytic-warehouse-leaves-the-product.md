# 0019. The analytic warehouse leaves the product

- Date: 2026-12-18
- Status: Accepted

## Context

`analytics/` held a dbt project, an OMOP DDL image and a Compose wrapper. An extract in the server
copied a pseudonymised snapshot of each facility into `ops_extract.entities`; dbt built it into an
`omop_<site>` schema that an analyst read through a reader role. A trigger on `entity_purges` and the
offboarding purge kept both copies in step with an erasure.

The product is being readied for one or two private practices. None of them runs a warehouse, and
none will for the pilot. The tooling was a second language (Python, dbt), a second dependency queue,
and a copy of pseudonymised data outside the at-rest envelope, kept by triggers and functions that
every erasure had to cross.

## Decision

The warehouse goes: `analytics/`, the extract, its scripts and the `ops_extract` schema. Migration
016 drops what the warehouse built in a facility database (each `omop_<site>` schema and its reader
role, the landing table, its functions and the purge trigger) before it drops the schema, so no
pseudonymised copy is left behind with nothing to erase it.

What stays: the research export on the workstation, the server's `/api/v1/data` routes (the
identified feed, its erasure feed and the pseudonymised archive), the OMOP vocabulary tables and the
curated `concept_mapping`. Their documentation moves to `docs/data.md`.

## Alternatives not taken

- Keeping the folder, unrun and out of CI. A pipeline nobody runs rots, and its triggers still sit on
  every erasure.
- Moving it to a repository of its own. Nobody would run it there either. The archive at `/data/omop`
  is the door a facility's own pipeline uses, and it does not need the landing zone.
- Dropping the schema and leaving the `omop_<site>` schemas. They hold pseudonymised patients that
  no erasure would reach any more.

## Consequences

A facility that wants OMOP tables in a database loads the `/data/omop` archive, or maps the
`/data/entities` feed itself, and applies `/data/purges` on every load. An erasure and an offboarding
no longer touch any schema but the care store's. A database that ran dbt loses those schemas when
016 is applied: back it up first if anyone still reads them. The tooling is in the history, in the
parent of the commit that removed it, for the day a facility asks for research tables again.
