## Why

Two ticket transitions supplied human-readable blocker identifiers and failed with internal foreign-key errors. Callers need to be able to use the same ticket references for blockers that they use for the transition target.

## What Changes

- Resolve each transition blocker reference within the target workspace before storing the dependency.
- Reject invalid references with an error naming the offending input and leave the ticket and blocker set unchanged.

## Capabilities

### New Capabilities

### Modified Capabilities

- `ticket-lifecycle` gains requirements for resolving and validating transition blockers.

## Impact

Ticket transition service, Weave tool description, and regression tests.
