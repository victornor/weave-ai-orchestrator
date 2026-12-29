# Tasks

## 1. Expose the read-only `work/` path for curation workers

- [ ] 1.1 Add a helper that creates or repairs `<home>/work` as a symlink to the project's primary clone and verifies its resolved path is that clone directory; call it when a no-worktree curation worker is spawned, leaving opted-in knowledge-repository worktree spawns unchanged.
- [ ] 1.2 Before every curation-originated turn is dispatched, after the existing checkout freshness gate, ensure and verify the `work/` alias; when it cannot be created or verified, block the ticket with an owner and action naming the project and work-path failure and do not spawn a runtime.
- [ ] 1.3 Make `weave_worktree_status` report the read-only curation work path (with `readOnly: true`, `hasWorktree: false`) instead of a null path for a no-worktree curation worker.

## 2. Update the curation instruction contract

- [ ] 2.1 Add the no-worktree/curation branch to `templates/worker.AGENTS.md.tmpl` and the built-in `packages/core/src/prompts/defaults.ts` fallback so a curator is told `work/` is the read-only primary clone, its write scope excludes `work/`, and it is not told to call `weave_worktree_status` or claim a branch.
- [ ] 2.2 Update `templates/brief.md.tmpl` and `BRIEF_TMPL` wording so the curation block states `work/` resolves to the absolute verified-current clone path and remains read-only; align the curation skill/PLAN wording where needed.

## 3. Add the curation startup readiness check and embedding probe

- [ ] 3.1 Add `probe()` to `EmbeddingIndex` and expose it on the knowledge service: single-flight through the existing guarded loader and cooldown, returns `EmbeddingStatus` with safe reason, embeds nothing and writes no knowledge.
- [ ] 3.2 After the curation freshness gate and work-path check, run the model probe for curation turns: log ready with cache location, or log the safe failure reason and record it on the curation ticket while letting the turn run keyword-only; record the readiness result per turn.

## 4. Tests and verification

- [ ] 4.1 Tests for curation spawn work-path alias, opted-in worktree curation unchanged, and `weave_worktree_status` reporting the read-only path.
- [ ] 4.2 Rendering tests for the no-worktree curation worker instructions and brief (no `weave_worktree_status` instruction, read-only `work/` contract, absolute path present).
- [ ] 4.3 Engine tests for curation startup readiness: alias repaired before dispatch, work-path failure blocks with no runtime, model probe ready and failure behavior, probe failure still runs the turn with keyword fallback recorded on the ticket.
- [ ] 4.4 Embedding probe unit tests: loads once, respects cooldown, returns safe reasons without secrets, embeds/writes nothing; extend the packaged daemon listener regression to the curation startup probe path and record any live-only verification as unverified.
- [ ] 4.5 Run `pnpm lint`, `pnpm typecheck`, and the capped core/server and UI test suites sequentially, paste both suite blocks in the report, update docs/PLAN where needed, link both incidents on the ticket/PR, and deliver.
