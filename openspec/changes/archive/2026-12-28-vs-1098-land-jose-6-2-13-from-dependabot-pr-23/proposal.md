## Why

Bring the reviewed Dependabot jose 6.2.13 update into current main through the daemon review and merge queue.

## What Changes

- Update the direct jose dependency ranges in core and server to `^6.2.13`.
- Resolve jose 6.2.13 in the shared pnpm lockfile for both direct consumers and the transitive consumer.

## Capabilities

The dependency update changes no specified behavior. This change uses `skip_specs: true`.

## Impact

The dependency diff covers `packages/core/package.json`, `packages/server/package.json`, and `pnpm-lock.yaml`.
