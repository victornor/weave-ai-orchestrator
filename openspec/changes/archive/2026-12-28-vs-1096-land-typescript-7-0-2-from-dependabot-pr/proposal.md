## Why

Dependabot PR #22 upgrades TypeScript to 7.0.2, but the project build loses Node declarations before it reaches the UI check. We need the upgrade to preserve strict checking across both environments.

## What Changes

- Adopt the two TypeScript ranges and locked compiler from #22 after verifying the compiler and native packages.
- Make Node types explicit where needed and resolve any remaining compiler diagnostics without runtime changes or relaxed checks.
- Deliver once through the ticket branch because the daemon checks the PR branch and SHA against the worktree.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ci-workflow` — require the project build and UI check to use the same locked TypeScript 7 compiler with their respective type environments.

## Impact

Root and UI dev dependencies, pnpm lockfile, Node project configuration and any declarations implicated by reproduced errors. CI job names, triggers, runtime dependencies and deployments stay unchanged.
