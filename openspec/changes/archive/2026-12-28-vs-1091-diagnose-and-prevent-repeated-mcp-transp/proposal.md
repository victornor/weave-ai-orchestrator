## Why

Workers report repeated 10–16 second HTTP failures and replies without usable JSON across unrelated tools. A missing reply can hide a committed mutation, yet current worker instructions treat it as proof of failure and recommend retrying.

## What Changes

- Reproduce the symptoms in isolated HTTP tests, varying client lifetime, connection reuse, call duration and daemon startup independently. Require evidence before selecting a preventive fix.
- Correlate sanitized transport observations through HTTP completion and make recovery bounded for verified safe reads.
- Require reconciliation of ambiguous writes, including in worker instructions. Test lost acknowledgements with real local effects and fake external destinations.

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-tools/call-failures` — extend failure attribution through response completion and define safe recovery after transport loss.

## Impact

Affects the server MCP route and HTTP adapter, worker guidance, operations documentation, tests, and the affected transport path identified by reproduction. Preserve tool schemas, run authorization and existing restart notice semantics. No live CLI probes, external deliveries or generic mutation retry layer.
