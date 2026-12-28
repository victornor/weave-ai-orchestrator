## Why

Dependabot PR #37 updates the GitHub Actions dependency used to install Node in CI and SDK publishing. Land the update through the daemon review queue and verify CI on the revision that will land.

## What Changes

- Update all five workflow references to the full commit SHA for actions/setup-node v7.2.0.
- Retain the Node 26 selection, pnpm cache configuration, and existing check names.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ci-workflow` documents the Node setup action and Node major required by CI and SDK publishing.

## Impact

The action pin changes in `.github/workflows/ci.yml` and `.github/workflows/publish-plugin-sdk.yml`.
