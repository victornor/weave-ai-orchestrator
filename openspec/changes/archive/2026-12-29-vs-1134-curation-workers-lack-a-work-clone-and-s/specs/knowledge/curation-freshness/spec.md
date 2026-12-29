## ADDED Requirements

### Requirement: A no-worktree curation worker has a read-only `work/` path

A project curation worker spawned without a worktree of its own SHALL have `work/` in its
home resolve to the project's primary clone after the curation freshness check has verified
that clone current and before the turn is dispatched. The path SHALL be an alias to the
primary clone, not a separate worktree, branch or copy; the worker SHALL NOT be asked to
commit, push or write through it. When the alias is absent or points elsewhere it SHALL be
created or repaired before each curation turn, and when it cannot be established or verified
as the primary clone directory the turn SHALL NOT be dispatched and the ticket SHALL be
blocked with an owner and action naming the failure.

The worker's instructions and brief SHALL describe `work/` as the read-only primary clone
verified current for the turn, SHALL NOT tell a no-worktree curation worker to create or
confirm a worktree, and SHALL NOT instruct it to call `weave_worktree_status` as if it had
one. If `weave_worktree_status` is called by a no-worktree curation worker, its result SHALL
name the read-only `work/` path rather than a null checkout. A project that has opted in to a
knowledge repository keeps its real worktree and branch unchanged.

#### Scenario: A curation worker starts with the documented work path

- **WHEN** a curation worker is spawned without a worktree for a project with a primary clone
- **THEN** `work/` in the worker's home resolves to that project's primary clone
- **AND** its instructions say `work/` is read-only and never direct it to commit, push or
  call `weave_worktree_status`

#### Scenario: A missing or stale alias is repaired before the turn

- **WHEN** a curation worker home has no `work/` path or its `work/` path points somewhere
  other than the project's current primary clone and a curation turn is dispatched
- **THEN** the alias is created or repaired to the primary clone after the freshness check
- **AND** the turn runs with the clone verified current

#### Scenario: A work path that cannot be established blocks the turn

- **WHEN** a curation turn is dispatched and the read-only `work/` path cannot be created,
  repaired or verified as the project's primary clone directory
- **THEN** no runtime process is spawned for that turn
- **AND** the ticket is transitioned to `blocked` with an owner and an action naming the
  project and the work-path failure

#### Scenario: A worktree-status check does not claim the clone is missing

- **WHEN** `weave_worktree_status` is called for a no-worktree curation worker whose `work/`
  path resolves to the primary clone
- **THEN** the result names that read-only path instead of reporting no path at all
- **AND** it still does not claim the worker owns a writable worktree

#### Scenario: An opted-in knowledge-repository project is unchanged

- **WHEN** a curation worker is spawned for a project with a knowledge repository enabled
- **THEN** it still receives a real worktree and branch as before

### Requirement: A curation turn verifies its work path and embedding model before it starts

After the checkout freshness check and before a curation-originated ticket's turn is
dispatched, the daemon SHALL perform a startup readiness check that verifies the read-only
`work/` path and probes the embedding model load through the existing guarded lazy loader.
The probe SHALL use the same single-flight, cooldown and guarded failure handling as semantic
search, SHALL NOT embed content, and SHALL return the semantic status and safe failure reason.
A successful probe SHALL be logged as ready with the configured cache location. A failed
model probe SHALL NOT block the curation turn or disable keyword search; it SHALL be logged
with the safe failure reason (no credentials) and recorded on the curation ticket so the
keyword-only pass is visible. A readiness result SHALL be recorded per turn so a worker that
never reached semantic search or fact-checking is diagnosable from the turn record.

#### Scenario: A curation turn starts with the model ready

- **WHEN** a curation turn's startup readiness check runs and the embedding model loads
- **THEN** the turn proceeds with semantic search ready
- **AND** the ready result is logged with the model cache location

#### Scenario: A curation turn starts when the model cannot load

- **WHEN** a curation turn's startup readiness check runs and the embedding model cannot load
- **THEN** the turn still runs and keyword search remains available
- **AND** the safe failure reason is logged and recorded on the curation ticket so the pass
  is reported as keyword-only

#### Scenario: The model probe respects the retry cooldown

- **WHEN** the startup readiness probe fails and another curation turn starts before the
  cooldown has elapsed
- **THEN** the probe returns the same failure without attempting another model load or
  download

#### Scenario: A probe failure does not write or embed knowledge

- **WHEN** the startup readiness model probe runs
- **THEN** it loads or verifies the embedder only and writes, changes and embeds no knowledge
  file, chunk or vector
