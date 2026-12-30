## Why

A workspace is registered under its slug and its internal id, and `/api/w/:ws/*` resolves either.
The agent REST routes under `/api/w/:ws/agent/*` compare the run token's workspace against the
workspace's internal id alone, so an agent whose CLI puts the slug in the path (`weave agent inbox`,
`weave ticket get`, `weave worktree status`, direct `curl`) gets `403 run token belongs to another
workspace` for its own workspace while `/mcp/runs/<runId>` works.

## What Changes

- The agent routes authorize a run token against the resolved workspace by both its internal id and
  its slug, so a token from the same workspace is accepted whichever identifier the path used.
- Cross-workspace isolation stays strict: a token whose workspace is a different workspace (by id or
  slug) is still refused with the same `403 forbidden` error.
- Tests cover id and slug paths for the agent routes and cross-workspace denial; the CLI's workspace
  resolution is verified to send the same identifier the server resolves.

## Capabilities

### New Capabilities
- `agent-rest/run-token-workspace`: authorizing a run token on the workspace-scoped agent REST routes
  regardless of whether the path names the workspace by id or by slug.

## Impact

- `packages/server/src/routes/agent.ts`, `packages/server/src/types.ts` (the matched workspace keeps
  its path identifier alongside the runtime).
- Tests in `packages/server/test` and `packages/cli/src`.
- No schema change, no API shape change, no new endpoint.
