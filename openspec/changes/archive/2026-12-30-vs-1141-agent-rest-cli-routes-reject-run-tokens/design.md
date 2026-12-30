## Context

`deps.workspaces` is keyed by both the workspace slug (`ctx.config.id`, from `workspace.yaml`) and
its internal ULID (`ctx.workspaceId`) — see `loadWorkspaceInto` in `packages/server/src/daemon.ts`.
The `/api/w/:ws` middleware resolves either key to one `WorkspaceRuntime`, whose `id` is the slug.
`authMiddleware` already resolves the run token's own workspace from the token's `wid` claim through
the same map and verifies its signature with that workspace's secret.

The bug is only in `packages/server/src/routes/agent.ts`: it compares `claims.workspaceId` (the
internal ULID) to `ws.id` (the runtime's id, the slug), so any workspace whose slug differs from its
id fails for every agent REST call made with the slug path — and passes only when the path happens to
contain the internal id.

## Goals / Non-Goals

**Goals**
- Authorize by resolved workspace identity: the matched `WorkspaceRuntime`, not the literal path segment.
- Keep a strict `403 forbidden` for a token from another workspace.
- Cover id and slug paths and cross-workspace denial with tests.

**Non-Goals**
- No schema change, no new route, no change to `RUN_TOKEN_PATHS`, no change to what a token may call.
- Not relaxing the public-listener refusal of run tokens.

## Decisions

- **Carry identity, not the path string.** Add an optional `key`/`matchedBy` on the workspace
  middleware's variable (or compare through the `deps.workspaces` map: the principal's claims
  `workspaceId` equals `ws.ctx.workspaceId`, the runtime's internal id). The simplest correct compare
  is `claims.workspaceId !== ws.ctx.workspaceId` — the runtime is the single object both keys
  resolved to, and `ws.ctx.workspaceId` is always the internal id the claim is signed with. The slug
  path and the id path both reach the same `ws`, so no path-string parsing is needed.
- **Alternative considered:** comparing `claims.workspaceId` to `ws.id || ws.ctx.config.id` — extra
  spellings to keep in sync and unnecessary; one canonical internal id on each side is enough.
- **CLI side needs no change** if the server resolves the slug: `resolveWorkspaceId` already sends
  `--workspace`/`AC_WORKSPACE`/context/slug from `workspace.yaml`/singleton. A CLI test asserts the
  path it builds carries that identifier; the server test proves both spellings resolve.

## Risks / Trade-offs

- [A workspace whose slug equals another workspace's id] → `deps.workspaces` is keyed by both; the
  architecture already assumes ids and slugs are distinct. The compare uses `ws.ctx.workspaceId`, so a
  collision still picks the one the map resolves and the claim must match that workspace's internal
  id; a mismatch is refused.
- [Regression on unknown workspace] → the middleware's `404 not_found` runs before the agent router,
  unchanged.

## Migration Plan

None — server-only fix, no data or config change.
