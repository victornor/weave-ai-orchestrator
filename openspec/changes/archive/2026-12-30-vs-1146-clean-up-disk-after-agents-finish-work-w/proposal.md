## Why

The workspace filesystem reached 99% full on 2026-12-30 (17 GB free of 1.6 TB). The audit found
`v-services/workers` at 29 GB across 18 homes — 8.6 GB `node_modules` and about 17 GB `bin`/`obj`
build outputs — and `v-services/archive/workers` at 12 GB. The existing sweeps reclaim only a
provably landed, clean home older than `workerArchiveDays`; a finished worker whose work has not
landed keeps its entire checkout, including build outputs, and old archive directories were only
age-pruned with no count bound.

The daemon already warns on low free space (`disk-space-warning`, VS-955), so the gap is the
reclamation itself: derived build outputs are not work and can be stripped as soon as a worker
finishes, archive retention needs a safe count bound as well as age, and operators need one command
that can clear the existing backlog and report what it freed.

## What Changes

- Add a derived-output cleanup for finished (`done`/`retired`) worker and planner checkouts. It
  removes only git-ignored dependency/build/cache directories (`node_modules`, `bin`, `obj`,
  `dist`, `build`, `.cache` and similar) whose files are untracked; tracked files and untracked,
  non-ignored files are never touched. It runs when a ticket finishes, when retirement is refused,
  and in the daily retention pass.
- Retained copies that still hold unlanded commits or uncommitted files keep those files exactly as
  they are; only derived outputs are removed, never the checkout or the branch. The existing
  landed-home reclaim and the captain-approved retained-copy reclaim are unchanged.
- Extend worker archive retention with a configurable count cap (`workerArchiveMaxCount`, default
  50) alongside the existing age window (`workerArchiveDays`, default 30). An archive entry that
  still contains a checkout (`work/`) or belongs to an agent that is not finished is never pruned.
- Add `weave workspace clean-disk [--dry-run] [--ignore-age] [--include-clones]`, backed by a
  workspace route, which runs derived-output cleanup, archive retention and the landed-home reclaim
  with the same safety rules and reports estimated/reclaimed bytes. It is the one-time backlog
  command and is documented in a runbook.
- Project clones are a shared warm cache (`warmPaths` / `setupCommand`), so their derived outputs
  are not removed automatically; the one-time command removes them only with the explicit
  `--include-clones` opt-in and only from projects with no live worker checkouts.
- The existing low-free-space warning stays as it is and continues to name the top retained copies
  and point at the storage view and `weave worker retained`.

## Capabilities

### New Capabilities
- `worker-disk-reclamation`: derived build-output cleanup for finished worker checkouts, configurable
  archive retention, and the one-time backlog cleanup command with safety rules and byte reporting.

### Modified Capabilities
- `worker-home-retention`: the archive sweep now honours the configurable count cap and never prunes
  an archive entry that still holds a checkout or a non-finished agent.

## Impact

- `packages/core/src/workers/` (new disk-cleanup module and service methods), `packages/core/src/supervisor/index.ts`
  (retention pass), `packages/core/src/tickets/service.ts` (terminal cleanup hook), `packages/core/src/api.ts`.
- `packages/shared/src/config.ts` for `workerArchiveMaxCount`; `packages/server/src/routes/workspace.ts`
  and `packages/server/src/routetable.ts`; `packages/cli/src/commands/workspace.ts`.
- `docs/` runbook for the one-time cleanup.
- Tests for the cleanup decisions (landed removed, unlanded kept, dirty kept, tracked `bin` kept),
  archive retention, and the CLI route/command.
