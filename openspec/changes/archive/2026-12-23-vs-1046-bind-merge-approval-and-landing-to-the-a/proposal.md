## Why

A task inheriting edge received a “Land on edge” approval for a PR targeting main. Today the card describes configuration while landing acts on a URL. An approval can therefore authorize a different change or destination from the one reviewed.

## What Changes

- Verify forge identity, base, head branch and commit against delivery intent before offering a merge. Show the verified destination, source, revision and method.
- Bind approval to that evidence and check again at answer and execution, including automated paths and retries. Refuse uncertain evidence and require fresh approval after drift.
- Preserve the configured merge policy and verify the outcome before crediting delivery.

## Capabilities

### New Capabilities

### Modified Capabilities

- `ticket-delivery/pull-request` — require verified PR evidence throughout ticket approval and landing, including when the forge cannot be read.

## Impact

Forge SDK and GitHub adapter, ticket service, decision handling, archive and merge execution, regression tests. Existing unbound cards cannot authorize a PR merge.

## Non-goals

No live merges, edits to issued approvals, project policy changes, new promotion path or changes to local-branch delivery.
