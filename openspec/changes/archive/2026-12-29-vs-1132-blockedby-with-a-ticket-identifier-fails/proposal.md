## Why

Creating a ticket with `blockedBy: ["VS-1127"]` fails with a raw `FOREIGN KEY constraint failed` because the create path validates the identifier but then stores the raw identifier string in `ticket_relations.related_ticket_id`, which expects an internal ticket ID. The transition path already resolves identifiers (VS-1045), but the create and blocker-replacement paths do not, and all of them accept a blocker that belongs to another project.

## What Changes

- Resolve every `blockedBy` reference — internal ID or human-readable identifier, case-insensitive — to its canonical internal ticket ID before validation, cycle checks, open-blocker checks, and relation writes.
- Apply the same resolution to ticket creation, ticket transition, and `setBlockers`.
- Reject an unknown or other-workspace reference with an actionable `not_found` error, and a reference belonging to a different project with a clear `validation` error naming the reference, instead of a raw foreign-key failure.
- Preserve existing behavior for omitted versus empty blocker lists and request atomicity when any reference is invalid.

## Capabilities

### New Capabilities

### Modified Capabilities

- `ticket-lifecycle`: blocker reference resolution extends from transition to ticket creation and blocker replacement, and rejects other-project references.

## Impact

- `packages/core/src/tickets/service.ts` — shared blocker-reference resolver used by `create`, `transition`, and `setBlockers`.
- `packages/core/src/tickets/tickets.test.ts` — tests for identifier, internal ID, unknown ID, cross-workspace ID, cross-project ID, mixed references, and atomic rejection on create.
- No database schema change.
