## Why

Landing can push an archive or an empty recovery commit before a worker can verify the final revision. Projects holding paid Actions need an authorized way to validate exactly what will land while retaining approval and forge protections.

## What Changes

- Add a default-off, owner-scoped hold before PR writes, then split preparation from explicit verified resume. Suppress automatic retries for held work across restarts.
- Request isolated local suites from a trusted external verifier and authenticate results for the archived revision and integrated tree.
- Require fresh no-run controls, narrowly classified optional hosted gaps and enforceable exclusive base updates. Verify the merged tree before completion.

## Capabilities

### New Capabilities
- `ticket-delivery/local-verification` defines the optional hold, verifier and guarded resume.

### Modified Capabilities
- `ticket-delivery/archive-before-merge` pauses opted-in requests after preparation even without an archive.

## Impact

Core ticket service, forge adapter, supervisor, persisted state, operator configuration, local tests and runbook. Requires independently provisioned trust and isolation before use.

## Non-goals

No deployment, activation, policy or credential changes, paid runs, synthetic statuses, target project edits or live merges.
