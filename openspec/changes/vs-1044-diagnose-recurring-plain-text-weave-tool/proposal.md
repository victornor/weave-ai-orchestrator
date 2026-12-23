## Why

VS-1044 reports plain errors on a read and a human send. A successful retry leaves the first send's delivery uncertain, and the available incident summary cannot locate the failure.

## What Changes

- Verify handled tool failures through the HTTP MCP endpoint and preserve their JSON contract.
- Contain reproducible tool result encoding failures and distinguish them from protocol errors and interrupted requests through sanitized diagnostics.
- Test lost responses with fake delivery and no automatic replay.

## Capabilities

### New Capabilities

- `agent-tools/call-failures` covers structured tool failures, safe diagnosis and uncertain writes.

### Modified Capabilities

None.

## Impact

Server MCP boundary, tests and incident review guidance. No new dependencies, storage, delivery retries or changes to client authentication.
