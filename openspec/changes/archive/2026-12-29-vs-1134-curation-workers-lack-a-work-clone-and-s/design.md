# Design

## Context

Incidents 01MATKJYSYH632E68CG31WHDHR (VS-1059) and 01MAX6C178591Z1Z52RFWJ1MXP (VS-1093)
both came from project curation workers.

### Missing `work/` path

- VS-256 made a curation worker's checkout the project's primary clone, passed to the brief as
  the absolute `worktree.path`, and `knowledge/curation-freshness` gates each turn on fetching and
  fast-forwarding that clone.
- `spawnCurator` spawns no-worktree curation workers with `noWorktree: true`, so the worker home
  contains `AGENTS.md`, `brief.md`, `notes.md` and skills, but no `work/` entry. `brief.md` says
  "`work/` is the project's primary clone" and then gives the absolute clone path, while
  `worker.AGENTS.md.tmpl` has no no-worktree branch and still says "your worktree is `work/`" and
  "call `weave_worktree_status`". That tool returns `{ hasWorktree: false, path: null, branch: null }`
  when `agent.worktreePath` is null, matching the incident's `hasWorktree false` and absent `work/`.
- PLAN §13.4 and `skills/weave-ai-knowledge/references/curation.md` already promise `work/` is the
  read-only primary clone for fact-checking. The implementation never created the alias.

### Embedding model load failure

- VS-1016 (commit `4509fccb`, merged 2026-12-28 05:06Z) root-caused the packaged model failure:
  Hono's `createAdaptorServer` defaults to `overrideGlobalObjects: true`, replacing Node's global
  `Response`/fetch. `@huggingface/transformers` 4.3 only takes the Node file-cache path when the
  fetch response is a native `Response`; with the replaced constructor it skipped the cache write and
  model resolution threw `Unable to get model file path or buffer.` VS-1016 sets
  `overrideGlobalObjects: false` on all daemon listeners and added the regression in
  `packages/server/test/daemon.test.ts`.
- VS-1093's curation turn ran 2026-12-28 02:05–02:08Z, before that merge; VS-1059 is older. No
  second model-load defect is present in this worktree's code. What remains missing is a
  curation-specific startup check that verifies the model path through the curation turn and fails
  visibly instead of only when the agent happens to call semantic search.
- The live daemon runs a release built before VS-1016 until the owner runs `weave daemon upgrade`;
  this change cannot deploy it and will state that in the PR and ticket.

## Decisions

1. **Expose `work/` as a read-only symlink to the primary clone, not a new worktree.** A worktree
   would need its own freshness handling and contradict VS-256's single verified primary clone; a
   copy would drift. A helper creates/replaces `<home>/work` as a symlink to `project.clonePath`
   at curation spawn and repairs it before each curation turn (after the freshness gate so the
   target is current). It verifies the resolved real path equals the clone and is a directory; a
   failure blocks the ticket with `{ owner: 'weaver', action: ... }` naming the project and work
   path. Read-only remains a contract instruction, not filesystem permissions: the daemon must not
   chmod or alter the primary clone, and the existing clone-recovery guard still catches stray
   writes.
2. **Make the curation instruction contract consistent.** `worker.AGENTS.md.tmpl` (and built-in
   `WORKER_TMPL`) get a `brief.noWorktree` branch: introduce `work/` as the read-only primary
   clone, scope writes to the worker home, ticket and project KB (never `work/`), do not instruct
   `weave_worktree_status`, and do not claim a branch. `brief.md.tmpl` keeps the absolute path and
   states `work/` resolves to it. `weave_worktree_status` returns the read-only path (with
   `readOnly: true`, `hasWorktree: false`) for a no-worktree curation worker instead of a null
   path. `skills/weave-ai-knowledge/references/curation.md` continues to name `work/`; no skill
   rewrite is needed beyond any wording needed to match the verified alias.
3. **Add a curation startup readiness check after the freshness gate.** The run engine, for a
   curation ticket, first runs the existing fetch/ff gate, then:
   - ensures and verifies the `work/` alias (failure blocks, no runtime spawned);
   - calls a new `probe()` on the embedding index via the knowledge service. `probe()` reuses the
     existing single-flight `ensure()` path and cooldown, loads or verifies the embedder/extension
     only, embeds nothing and writes no knowledge, and returns `EmbeddingStatus`.
   On `ready`, log the ready result with the configured cache location. On `unavailable`, log the
   safe reason and add a curation-ticket status comment stating semantic search is unavailable with
   the reason so the keyword-only pass is visible; the turn still runs and keyword search stays
   available. This is the deliberate exception to the lazy semantic-search rule: only curation
   turns probe, and the exception is recorded as a delta in `knowledge/semantic-search`.
4. **Test at both layers.** Unit/integration tests cover the alias creation/repair, worktree
   status shape, no-worktree prompt rendering, readiness block and probe logging/record passing,
   and probe cooldown/no-embed behavior. The packaged daemon regression from VS-1016 is extended to
   assert a curation startup probe on the real listener path still caches the model file; live
   host verification of the installed release stays outside the ticket and is stated as
   unverified.

## Risks / Trade-offs

- A symlink does not enforce read-only at the OS level; an agent could still write through it. The
  contract forbids it, and stray writes are still caught as primary-clone divergence on the next
  curation gate. Making the clone read-only would break other daemon operations.
- Probing the model on every curation turn means a cold download can delay the first curation
  turn; the turn proceeds keyword-only on failure and the cooldown prevents repeated attempts.
- The model-load defect is fixed only after the owner upgrades the daemon release; the PR will say
  so explicitly and link both incidents.

## Open questions

None; both incident causes are accounted for in code or in the upgrade note.
