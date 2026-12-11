# Decision records

Why the product is built the way it is, one decision per file. A record is history, not a
constraint: when a better choice appears, a new record supersedes the old one and says why. The
code and the records in force say the same thing; a gap between them is a bug to fix at once.

Write one when a choice changes a contract or is costly to undo: the data model, the sync protocol,
a security strategy, a dependency the product leans on, what a package is for. Not for an
implementation detail or a convention of style.

## Format

`NNNN-short-title.md`, numbered in order, a number never reused. One page at most.

```markdown
# NNNN. Short title of the decision

- Date: YYYY-MM-DD
- Status: Accepted | Superseded by NNNN
- Supersedes: NNNN (when it does)

## Context

The problem, the constraints, what made a decision necessary.

## Decision

What is decided, in one or two plain sentences.

## Alternatives not taken

Each serious option, and why not.

## Consequences

What becomes simpler, what becomes harder, what to watch.
```

A record is never rewritten after it is accepted, except to mark it superseded.
