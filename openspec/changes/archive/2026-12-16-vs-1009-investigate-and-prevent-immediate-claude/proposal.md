## Why

On December 15 the daemon reported 18 agents paused 1.596 seconds after announcing Claude login recovery. Similar November reports warrant checking whether the evidence for recovery can predate the failure it clears.

## What Changes

- Reproduce overlapping turns, delayed account checks and missing credential expiry evidence with simulated responses in isolated workspaces.
- Require current evidence for the affected workspace and runtime before announcing recovery or releasing waiting work. Fix only paths demonstrated by failing tests.
- Preserve immediate reporting of actual failures, queued wakes, operator re-checks and automatic recovery after a verified change. Report external-only findings without speculative production edits.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-credentials/login-outage` — define when a recovery signal applies to the current outage.

## Impact

Core run completion, login gate, account state and their tests. No live credential access, new provider requests, public API changes or operator actions.
