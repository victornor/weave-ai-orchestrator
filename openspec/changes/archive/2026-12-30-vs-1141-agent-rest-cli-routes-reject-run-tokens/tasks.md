## 1. Fix the authorization compare

- [x] 1.1 In `packages/server/src/routes/agent.ts`, compare the run token's `workspaceId` claim to the resolved runtime's internal id (`ws.ctx.workspaceId`) instead of `ws.id`; keep the `403 forbidden` message for a mismatch. Verify with `pnpm --filter @weave-ai/server typecheck` (or `pnpm typecheck`).
- [x] 1.2 Confirm no other agent-surface check compares the claim to the slug (grep `claims.workspaceId` in `packages/server/src`), and that unknown workspace paths still 404 before the agent router.

## 2. Tests

- [x] 2.1 Add server tests (in `packages/server/test/app.test.ts` or a new test file) where a workspace's id differs from its slug: a run token signed for that workspace reaches `/api/w/<slug>/agent/inbox` and `/api/w/<slug>/agent/tools/<tool>` with `200`, and reaches `/api/w/<id>/agent/inbox` with `200`; verify by running the new tests with vitest.
- [x] 2.2 Add cross-workspace denial tests: the same token on another workspace's slug path and id path returns `403 forbidden` with `run token belongs to another workspace` and the tool does not run.
- [x] 2.3 Add a CLI test (in `packages/cli/src/api.test.ts` or `packages/cli/src/resolve` tests) proving a slug-named workspace client builds `/api/w/<slug>/agent/...` paths and that the server accepts that identifier; verify with the CLI test suite.

## 3. Verify

- [x] 3.1 Run `pnpm lint && pnpm typecheck` and the changed test files; then one full `pnpm test` in the foreground and report both suite blocks verbatim.
