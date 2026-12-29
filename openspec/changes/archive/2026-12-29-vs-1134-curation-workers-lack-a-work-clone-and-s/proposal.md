# Proposal

## Why

Two curation workers filed incidents during the last curation passes:

- `01MATKJYSYH632E68CG31WHDHR` (VS-1059) and `01MAX6C178591Z1Z52RFWJ1MXP` (VS-1093)
  reported that the read-only `work/` path the curation contract names was absent and
  `weave_worktree_status` reported `hasWorktree: false`, so the worker could not follow the
  documented fact-check step without falling back to the absolute clone path in its brief.
- Both incidents also reported semantic search unavailable because the embedding model failed
  to load, forcing a keyword-only curation pass. The packaged model-load failure was
  root-caused and fixed on `main` by VS-1016 (commit `4509fccb`); both incidents predate that
  merge, and no curation-specific startup check verifies the fix holds when a curator starts.

Curation must find duplicates by meaning and fact-check claims against the repository. A
curation worker that starts without the documented `work/` path or without knowing up front
whether the embedding model loaded does the weaker job silently.

## What Changes

- Expose the project's primary clone as a read-only `work/` path in the curation worker's home
  (a symlink to the primary clone, not a worktree or branch), maintained at spawn and repaired
  before every curation turn after the existing freshness gate. Update worker instructions,
  brief and `weave_worktree_status` so a no-worktree curator is told `work/` is read-only and
  is never sent looking for a worktree it does not have.
- Add a curation-turn startup readiness check after the checkout freshness gate: verify the
  `work/` path resolves to the verified-current primary clone, and probe the embedding model
  load through the existing guarded lazy loader so a broken cache, dependency or download is
  reported before the turn starts. A work-path failure blocks the ticket with an actionable
  reason; a model failure leaves keyword search available and is recorded with the safe
  reason instead of blocking the curation.
- Add tests for curation worker startup (work path plus model load/probe), the curation
  instruction contract, and the existing packaged model-cache regression extended to the
  curation path. Link both incidents on the change and PR.

## Capabilities

### New Capabilities

### Modified Capabilities

- `knowledge/curation-freshness`: adds the read-only `work/` path for no-worktree curation
  workers and the curation-turn startup readiness check (work path and embedding-model probe).
- `knowledge/semantic-search`: permits the curation startup readiness probe to load the
  embedding model before a curation turn so failures are surfaced up front, while keeping
  lazy loading for daemon start-up and every other turn.

## Impact

- Core workers/worktree alias creation and curation spawn; run engine curation preflight after
  the freshness gate; knowledge embedding index probe API.
- Worker prompt templates (`worker.AGENTS.md.tmpl`, `brief.md.tmpl`, built-in fallbacks) and
  curation skill wording; `weave_worktree_status` output for a no-worktree curation worker.
- No new dependencies, schema, tool names or configuration. Does not re-fix the VS-1016
  listener defect; it verifies the fix through the curation startup path and documents the
  upgrade requirement.
