## Why

Dependabot PR #32 updates the pnpm setup action to 6.1.1. Deliver the update through the daemon review and merge queue with checks against the current landing branch.

## What Changes

- Update all five pnpm setup action references in CI and plugin SDK publishing to the full commit SHA for 6.1.1.
- Verify upstream provenance, current-main compatibility and required checks on the final revision before landing.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ci-workflow` records the approved pnpm setup action pin used by CI and plugin SDK publishing.

## Impact

The action references in `.github/workflows/ci.yml` and `.github/workflows/publish-plugin-sdk.yml` change. Workflow inputs, triggers, required checks and the repository's Node and pnpm version selectors stay as they are.
