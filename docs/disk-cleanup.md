# Disk cleanup after workers finish

Weave AI warns when the filesystem holding a workspace root is nearly full (the
`disk-space-warning` check: below 10 % free or 50 GiB free by default, checked every 10 minutes,
once per low episode). The warning names the largest retained worker copies and points at
Settings → Storage / `weave worker retained`; it never deletes anything itself.

## What is reclaimed automatically

- **Derived build outputs** in finished (`done` or `retired`) worker and planner checkouts:
  git-ignored `node_modules`, `bin`, `obj`, `dist`, `build`, `.next`, `.turbo`, `.cache`,
  `coverage`, `__pycache__`, `.pytest_cache` and `.venv` directories that contain no tracked file.
  This runs when retirement refuses to remove an unlanded/dirty checkout, when a terminal ticket
  releases its worker, and in the daily retention pass.
- **Landed worker homes** whose checkout is clean and whose work is proven landed past
  `workerArchiveDays` (default 30), through the existing provider path with the branch kept.
- **Worker archives** under `archive/workers`: pruned when older than `workerArchiveDays` or beyond
  the newest `workerArchiveMaxCount` entries (default 50; `0` disables the count cap). An archive
  entry that still contains a `work/` checkout or belongs to an agent that is not `retired`/`done`
  is never pruned.

Unlanded work is never removed automatically: tracked edits, untracked non-ignored files, commits
on unlanded branches and retained copies remain exactly as they are. Removing a retained copy that
holds unlanded work still requires captain's `discard_approval` via `weave worker reclaim`.

## One-time backlog cleanup

Inspect first, then run for real:

```
weave workspace clean-disk --dry-run
weave workspace clean-disk
```

- `--dry-run` lists the derived-output candidates, archive candidates, landed-home candidates and
  every refusal, with estimated bytes, and deletes nothing.
- `--ignore-age` also reclaims landed homes inside the retention window and announces the window it
  bypasses before deleting. It skips only the age rule; the clean-worktree and landed-proof checks
  still apply.
- `--include-clones` also removes ignored derived build outputs from project clones that have no
  live worker checkout. Project clones are a shared warm cache (`warmPaths` / `setupCommand`), so
  this is off by default; the next worker setup recreates its dependencies.
- `--json` prints the full result, including bytes per category and total.

The same operation is available as `POST /api/w/<workspace>/clean-disk` with
`{ "dryRun": true, "ignoreAge": false, "includeClones": false }`.

## Operators' safety checks

The cleanup decisions are covered by tests in `packages/core/src/workers/diskCleanup.test.ts` and
`packages/core/src/supervisor/supervisor.test.ts`: a landed worktree loses its ignored build
outputs, an unlanded copy keeps its commits and modified/untracked files while losing only ignored
`node_modules`, a dirty worktree is kept, a tracked `bin/` survives, a live worker is untouched,
archive age/count pruning protects `work/` and non-finished agents, and the one-time command's dry
run, byte reporting and clone opt-in are tested through the route and CLI.
