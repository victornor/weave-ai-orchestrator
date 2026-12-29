# knowledge/curation-freshness Specification

## Purpose
Describes the precondition a curation ticket's turn must satisfy before it runs: the primary clone it
will fact-check against must be verified current against the project's landing branch. Governs what
happens, and what is reported to the human, when that cannot be established. Complements
`knowledge/scheduled-curation`, which governs when a curation run is asked for, not what a curation
turn may do once it starts.

## Requirements

### Requirement: A curation turn only runs once its checkout is verified current

Before a curation-originated ticket's turn is dispatched to a runtime, the system SHALL fetch the
project's primary clone and fast-forward it to `origin/<landingBranch>`. When that fast-forward fails
because the remote's history was rewritten, the system SHALL attempt the guarded recovery defined by
`project-overview/clone-recovery` before deciding the checkout could not be verified. The turn SHALL run
once the clone matches `origin/<landingBranch>` — whether that took a plain fast-forward or recovery from
a rewritten remote. This check SHALL be performed on every turn the ticket takes, not only its first.

#### Scenario: The primary clone is behind and catches up cleanly

- **WHEN** a curation ticket's turn is dispatched and the project's primary clone is behind
  `origin/<landingBranch>` with no local divergence
- **THEN** the clone is fetched and fast-forwarded to `origin/<landingBranch>` before the turn runs
- **AND** the turn runs, and any fact-check the curator performs against the checkout reflects
  `origin/<landingBranch>`'s current tip, including content added after the clone's previous state

#### Scenario: The primary clone is already current

- **WHEN** a curation ticket's turn is dispatched and the project's primary clone already matches
  `origin/<landingBranch>`
- **THEN** the turn runs without being delayed by the check finding anything to change

#### Scenario: The primary clone diverged only because the remote was rewritten

- **WHEN** a curation ticket's turn is dispatched and the project's primary clone cannot be fast-forwarded
  solely because `origin/<landingBranch>`'s history was rewritten since the clone's branch was last
  confirmed to match it
- **THEN** the clone is reset to match `origin/<landingBranch>`'s current tip before the turn runs
- **AND** the turn runs normally, and the ticket is never transitioned to `blocked` for this

### Requirement: A turn does not run when freshness cannot be established

When the fetch fails, or the primary clone has diverged from `origin/<landingBranch>` and the guarded
recovery defined by `project-overview/clone-recovery` cannot resolve it, the system SHALL NOT dispatch
the curation turn to a runtime. The system SHALL transition the ticket to `blocked` with an owner and an
action naming what could not be verified, instead of leaving the ticket in its prior status or silently
retrying.

When fetching `origin` fails with a transient network or transport error — a connect timeout, a reset
connection, a DNS failure, or "Could not read from remote repository" immediately following one of
those — the system SHALL retry the fetch with bounded backoff (up to 3 attempts total, spread over
roughly 2 minutes) before deciding the checkout could not be verified, logging each attempt. A fetch
failure that is not transient (an authentication or permission failure, a missing repository) SHALL
still fail on the first attempt, with no retry.

#### Scenario: The clone cannot be fast-forwarded

- **WHEN** a curation ticket's turn is dispatched and the project's primary clone has local commits
  that make `origin/<landingBranch>` unreachable by fast-forward, and those commits are not simply the
  stale copy of a rewritten remote — the guarded recovery refuses to reset the clone
- **THEN** no runtime process is spawned for that turn
- **AND** the ticket is transitioned to `blocked` with `{owner: "conductor", action: "..."}` naming
  the project and that its primary clone holds a commit not present on the remote
- **AND** no knowledge write happens as a result of this turn

#### Scenario: The fetch fails transiently and then succeeds on retry

- **WHEN** a curation ticket's turn is dispatched and fetching `origin` for the project's primary
  clone fails once with a transient network error (for example a connect timeout) and a retry within
  the backoff window succeeds
- **THEN** the turn proceeds as though the fetch had succeeded on the first attempt
- **AND** the ticket is never transitioned to `blocked` for this
- **AND** each attempt, including the failed one, is logged

#### Scenario: The fetch itself fails

- **WHEN** a curation ticket's turn is dispatched and fetching `origin` for the project's primary
  clone fails with a non-transient error (an authentication or permission failure, or the repository
  cannot be found) — or with a transient network error that has not cleared after the bounded retries
  above
- **THEN** no runtime process is spawned for that turn
- **AND** the ticket is transitioned to `blocked` with `{owner: "conductor", action: "..."}` naming
  the fetch failure — stating how many attempts were made when more than one was — and, for a
  non-transient error, no retry was attempted first
- **AND** no knowledge write happens as a result of this turn

#### Scenario: A relaunch is checked the same way as a first turn

- **WHEN** a curation ticket that already took one successful turn is relaunched, or takes a second
  turn after a human comment, and at that later point the primary clone cannot be verified current
- **THEN** the later turn is blocked exactly as a first turn would be — freshness from an earlier turn
  is not treated as still valid

### Requirement: A curation turn is told where its verified checkout is and when it was verified

When a curation turn runs, the brief SHALL state the primary clone's real, absolute path — not a
placeholder the worker must resolve itself — and the moment the daemon just confirmed it matches
`origin/<landingBranch>`.

#### Scenario: The brief names the real path

- **WHEN** a curation turn's brief is rendered after its checkout was verified current
- **THEN** the brief's reference to the fact-checking checkout resolves to the project's actual clone
  path on disk, and states the time that checkout was last confirmed to match
  `origin/<landingBranch>`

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
