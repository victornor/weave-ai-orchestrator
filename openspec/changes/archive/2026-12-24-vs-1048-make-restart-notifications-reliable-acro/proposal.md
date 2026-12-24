## Why

Two workspaces reported interrupted Weaver sends shortly after a restart. A failed MCP exchange leaves the caller unable to tell whether the primary thread already contains the summary. Repeating an ordinary send risks a duplicate.

## What Changes

- Preserve the immediate daemon line and separate Weaver paragraph for each workspace and restart.
- Give the Weaver a restart-specific check and send path tied to the wake and the original primary thread. Recover by checking durable state before submitting a missing summary.
- Report stored message identity and channel status separately. Give explicit inspection steps when confirmation is unavailable.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `daemon-restart/restart-announcement`: Recover the summary once per workspace and boot after interrupted MCP calls.

## Impact

Touches restart announcement and MCP handling in server, core thread storage, Weaver instructions, operations guidance and mock tests. Reuses existing message storage. Ordinary sends, external adapter retry policy, upgrades and deployment remain unchanged.
