## 1. Cleanup decisions and derived-output cleaner

- [x] 1.1 Add a workspace disk-cleanup module in `packages/core/src/workers/` with a fixed derived-output allowlist and a pure decision helper that removes only allowlisted directories whose contents are git-ignored and contain no tracked file; include a safe `plan`/`apply` split and byte accounting.
- [x] 1.2 Add `cleanFinishedBuildOutputs(actor, { dryRun })` on the workers service for finished (`done`/`retired`) worker and planner checkouts, recording bytes and an activity entry per cleaned copy; skip live agents and never touch tracked or untracked non-ignored files.
- [x] 1.3 Wire the cleaner into the terminal-ticket worker cleanup, the `retireIfLanded` refusal path, and the daily `retentionPass` so finished copies are cleaned on completion and in the backlog.

## 2. Archive retention

- [x] 2.1 Add `workerArchiveMaxCount` (default 50, `0` disables the cap) to `packages/shared/src/config.ts` defaults.
- [x] 2.2 Replace the supervisor archive sweep with a shared archive-retention function that prunes by `workerArchiveDays` or count beyond `workerArchiveMaxCount`, never prunes an entry containing `work/` or a non-finished agent, and reports what it pruned and kept.

## 3. One-time cleanup command and runbook

- [x] 3.1 Add `POST /api/w/:ws/clean-disk` (registered in the route table) and workspace service method to run derived-output cleanup, archive retention and the landed-home reclaim with `dryRun`, `ignoreAge` and `includeClones` options, reporting bytes per category and total; clone cleanup only with `includeClones` and no live worker checkouts.
- [x] 3.2 Add `weave workspace clean-disk [--dry-run] [--ignore-age] [--include-clones]` in `packages/cli/src/commands/workspace.ts`, including the announced age-window warning and JSON/table output.
- [x] 3.3 Add an operator runbook under `docs/` covering the low-disk warning, dry-run-first backlog cleanup, protection of unlanded work and project clone opt-in.

## 4. Tests and verification

- [x] 4.1 Add tests for cleanup decisions: landed worktree removes ignored build outputs, unlanded copy keeps commits/modified/untracked files but loses ignored `node_modules`, dirty worktree is kept, tracked `bin/` survives, live worker is untouched.
- [x] 4.2 Add archive-retention tests for age pruning, count-cap pruning, and protection of entries with `work/` or a non-finished agent.
- [x] 4.3 Add service/route/CLI tests for the one-time command body and byte reporting, including `--dry-run` doing nothing and `--include-clones` being opt-in.
- [ ] 4.4 Run `pnpm lint && pnpm typecheck`, the changed test files, then one full `pnpm test` in the foreground and report both suite blocks verbatim.
