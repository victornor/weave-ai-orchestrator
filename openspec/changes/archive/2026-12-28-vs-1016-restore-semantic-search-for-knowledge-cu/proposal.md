## Why

VS-892 retries model loads, yet project curation and weaver searches still encounter “Unable to get model file path or buffer.” Retrying the same unresolved model leaves agents dependent on exact wording and gives operators little evidence for recovery.

## What Changes

- Trace the installed Node runtime and quantized model through download, filesystem cache and ONNX loading. Fix the demonstrated failure and verify offline reuse.
- Identify the failing stage and give a safe recovery action when loading fails. Preserve lazy initialization, cooldown and explicit keyword fallback.
- Exercise project curation and weaver searches with real semantic results and test failure and recovery in isolation.

## Capabilities

### New Capabilities

### Modified Capabilities

- `knowledge/semantic-search` — require reliable packaged model resolution and actionable failure reasons.

## Impact

Core embedding loader, its runtime dependencies if implicated, and knowledge tool tests. No changes to tool shapes, project visibility, model identity, ranking or database schema.
