## Context

`worker-home-retention` (VS-859) reclaims a finished worker's home only when the checkout is clean,
the work is provably landed and `workerArchiveDays` has passed. `worker-retained-copies` (VS-955)
tracks everything else and removes it only after captain approves a `discard_approval` card.
Neither path touches the derived build outputs inside a checkout that is being kept, so every
finished/unlanded copy keeps its `node_modules`, `bin` and `obj` forever. The audit on 2026-12-30
found 29 GB under `workers/` and 12 GB under `archive/workers` on a filesystem with 17 GB free.

The supervisor already runs a daily retention pass and the server already has a low-disk warning
timer (`disk-space-warning`) that names the largest retained copies.

## Goals / Non-Goals

**Goals**
- Remove derived build outputs from finished worker checkouts without ever deleting tracked files or
  untracked non-ignored work.
- Reap a finished worktree automatically when the existing safety rules prove it landed and clean.
- Bound `archive/workers` by age and a configurable count while preserving recent and unlanded
  entries.
- Provide one safe, dry-runnable command for the existing backlog that reports bytes reclaimed, with
  a runbook.
- Give project clones the same treatment only through an explicit opt-in, because their outputs are
  the warm cache.

**Non-Goals**
- No change to the captain's approval gate for removing unlanded work (retained copies still require
  `discard_approval`).
- No new scheduler or daemon timer: cleanup uses the existing retention pass and terminal-worker
  hooks.
- No change to the low-disk warning thresholds or the storage view.
- No deletion of project clone `node_modules` by default.

## Decisions

1. **What counts as a derived output.** Only directories whose name is in a fixed allowlist
   (`node_modules`, `bin`, `obj`, `dist`, `build`, `.next`, `.turbo`, `.cache`, `coverage`,
   `__pycache__`, `.pytest_cache`, `.venv`) and whose contents are ignored by git, with no tracked
   file beneath them. The cleaner reads `git status --ignored --porcelain` / `git ls-files` for the
   worktree; an allowlisted path containing a tracked file is skipped. This keeps a repository's
   tracked `bin/` script safe while removing .NET `bin/obj` and Node `node_modules`.
2. **Safety order.** The cleaner never runs on a live agent (`provisioning`, `active`, `running`,
   `paused`, `error`). It only removes paths that are ignored and untracked, so an unlanded copy's
   commits, tracked edits and untracked leftovers are untouched. Worktree reaping stays in the
   existing `retireIfLanded` / `reclaimFinishedHomes` paths with their landed proof and age window.
3. **When it runs.** `retireIfLanded` cleans derived outputs before refusing to retire (dirty or
   unlanded), the terminal-ticket cleanup schedules the same clean after a worker becomes `done`,
   and the daily `retentionPass` scans all finished homes so the existing backlog is handled without
   an operator command. Every clean records bytes freed and an activity entry.
4. **Archive retention.** Keep `workerArchiveDays` as the age cutoff and add
   `defaults.workerArchiveMaxCount` (default 50; `0` disables the cap). Prune an archive entry when
   it is older than the age cutoff **or** it is beyond the newest `maxCount` entries. Never prune an
   entry that contains `work/` (it still looks like a checkout/unlanded copy), or whose matching
   agent row is not `retired`/`done`. Entries with no agent row are reported and only age-pruned with
   the old mtime fallback, so a directory is not silently lost.
5. **One-time command.** `weave workspace clean-disk [--dry-run] [--ignore-age] [--include-clones]`
   calls `POST /api/w/:ws/clean-disk`. It runs the derived-output pass, archive retention and
   `reclaimFinishedHomes` (with `ignoreAge` only when explicitly passed; the route uses the same
   announcement/dry-run pattern as `weave worker prune-homes`). `--include-clones` additionally
   removes ignored derived outputs from project clones that have no live worker checkout.
6. **Project clones.** Their `node_modules` is copied into new worktrees via `warmPaths`, so
   automatic removal would turn every worker setup into a fresh install. The opt-in clone pass is
   therefore part of the one-time command only and leaves project sources and tracked files alone.
7. **Warning.** Reuse the existing `disk-space-warning` incident/chat warning; the runbook points
   to it and to `weave workspace clean-disk --dry-run`, so no new alert code is needed.

## Risks / Trade-offs

- [A repo tracks a build directory name] → the tracked-file check skips it; a test covers a tracked
  `bin/` file surviving cleanup.
- [A build directory is untracked but not ignored] → it may be user work, so it is left alone; a
  test covers an untracked non-ignored file surviving.
- [Deleting `node_modules` from a project clone slows the next worker] → clones are opt-in only and
  the runbook warns; worker cleanup is unaffected because `setupCommand` recreates dependencies.
- [An archive entry holds the only copy of untracked leftovers] → archive entries with `work/` or a
  non-finished agent are never pruned; new cleanup only removes generated outputs, not archive
  `untracked/` files.

## Migration Plan

No schema migration: `workerArchiveMaxCount` is a new optional defaults field with a default, so
existing workspaces keep working. Operators clear the current backlog with
`weave workspace clean-disk --dry-run` first, then the real run; the dry run lists every candidate
and refusal and the real run reports bytes reclaimed.
