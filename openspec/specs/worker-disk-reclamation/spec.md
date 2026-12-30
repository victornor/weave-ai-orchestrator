# worker-disk-reclamation Specification

## Purpose
Keep disk use bounded after a worker finishes: strip derived build outputs from finished checkouts
without touching work, bound the worker archive by age and count, and offer one safe command to
clear the existing backlog and report reclaimed bytes.

## Requirements

### Requirement: Finished worker checkouts have their derived build outputs removed

When an agent of kind `worker` or `planner` is finished (`retired` or `done`), its checkout's
derived build outputs SHALL be removed without removing any tracked file or any untracked,
non-ignored file. The derived directories SHALL be restricted to a fixed allowlist including
`node_modules`, `bin`, `obj`, `dist`, `build`, `.cache`, `.next`, `.turbo`, `coverage`,
`__pycache__`, `.pytest_cache` and `.venv`; a candidate path SHALL be removed only when git reports
its contents as ignored and it contains no tracked file.

A live agent (`provisioning`, `active`, `running`, `paused`, `error`) SHALL never be cleaned. The
cleanup SHALL run for finished copies whether or not their work has landed; it SHALL NOT remove the
checkout, its branch, its commits, tracked changes or untracked non-ignored files. Each run SHALL
record the bytes freed and an activity entry per cleaned copy.

#### Scenario: Landed worktree removes its build outputs

- **WHEN** a finished worker's clean, landed checkout contains `node_modules` and `src/backend/bin` and `src/backend/obj` as git-ignored outputs
- **THEN** those directories are removed, the source files remain, and the bytes freed are reported

#### Scenario: Unlanded copy keeps its work but loses derived outputs

- **WHEN** a finished worker's checkout has a branch with unlanded commits and a modified tracked file, and also has a git-ignored `node_modules`
- **THEN** `node_modules` is removed while the commits, the modified file and every untracked non-ignored file remain unchanged

#### Scenario: A tracked bin directory survives

- **WHEN** an allowlisted directory such as `bin/` contains a file tracked in git
- **THEN** that directory is skipped and the tracked file remains

#### Scenario: A live worker is never cleaned

- **WHEN** an agent is `active` or `running`
- **THEN** the cleanup does not read or remove anything in its checkout

#### Scenario: Cleanup runs on completion and in the retention pass

- **WHEN** a ticket reaches a terminal status or the daily retention pass runs
- **THEN** the finished worker's derived outputs are cleaned and the result is recorded

### Requirement: A finished landed worktree is reaped through the existing safe path

When a finished worker's checkout is clean, its work is provably landed by the existing
`worker-landing-proof` rules and its age window permits it, the existing reclaim SHALL remove the
worktree through the provider and keep the branch. A dirty or unlanded checkout SHALL be kept
exactly as before. No new automatic path SHALL remove a copy that holds unlanded work.

#### Scenario: Landed and clean is reaped

- **WHEN** a finished worker is past `workerArchiveDays` with a clean, landed checkout
- **THEN** the checkout and home are removed through the provider with the branch kept

#### Scenario: Dirty or unlanded is kept

- **WHEN** a finished worker has modified or untracked non-ignored files, or no landed proof
- **THEN** its checkout and home are not removed

### Requirement: Worker archive retention is bounded by age and a configurable count

The archive sweep SHALL prune entries under the workspace worker archive according to
`defaults.workerArchiveDays` (age, default 30) and `defaults.workerArchiveMaxCount` (count, default
50; `0` disables the count cap). An entry SHALL be pruned when it is older than the age cutoff OR
when it is beyond the newest `workerArchiveMaxCount` entries. An archive entry that still contains a
`work/` checkout, or whose matching agent row is not `retired` or `done`, SHALL never be pruned and
SHALL be reported instead. A directory with no agent row SHALL use its mtime for age and be subject
to the same protection rules.

#### Scenario: Old archive is pruned

- **WHEN** an archive entry of a retired agent is older than `workerArchiveDays`
- **THEN** it is removed and the pass reports it

#### Scenario: Recent entries are kept and old ones over the cap are pruned

- **WHEN** an archive holds more entries than `workerArchiveMaxCount`, some younger than the age cutoff and some older
- **THEN** the newest `workerArchiveMaxCount` entries are kept and the entries beyond the cap that are also past the age cutoff are pruned

#### Scenario: An archive holding a checkout or a live agent is never pruned

- **WHEN** an archive entry contains `work/` or belongs to an agent that is still active
- **THEN** it is kept and reported regardless of its age or count position

### Requirement: One-time cleanup command clears the backlog and reports reclaimed space

`weave workspace clean-disk [--dry-run] [--ignore-age] [--include-clones]` SHALL be available,
backed by `POST /api/w/:ws/clean-disk`. It SHALL run the derived-output cleanup, archive retention
and the landed-home reclaim with the same checks as the automatic paths. With `--dry-run` it SHALL
list candidates and refusals and remove nothing. `--ignore-age` SHALL lift only the home-reclaim age
window for that invocation and SHALL state what it widens before deleting. `--include-clones` SHALL
remove ignored derived outputs from project clones only when the project has no live worker
checkout. The result SHALL report the bytes freed per category and in total.

#### Scenario: Dry run lists candidates and removes nothing

- **WHEN** the command runs with `--dry-run`
- **THEN** it lists the derived-output candidates, archive candidates and home candidates, reports estimated bytes, and removes nothing

#### Scenario: Real run reclaims and reports bytes

- **WHEN** the command runs without `--dry-run`
- **THEN** it performs the cleanup and reports the bytes reclaimed for build outputs, archives and homes

#### Scenario: Project clones are opt-in only

- **WHEN** the command runs without `--include-clones`
- **THEN** no project clone `node_modules` or build output is removed

#### Scenario: Ignoring the age window is announced

- **WHEN** the command runs with `--ignore-age`
- **THEN** it states the window it bypasses before deleting and does not change any other safety rule

### Requirement: The disk cleanup is documented for operators

A runbook in the repository SHALL document the low-disk warning, the dry-run-first backlog cleanup,
what is safe to reclaim, and how project clones and unlanded work are protected.

#### Scenario: An operator can run the backlog cleanup

- **WHEN** an operator reads the runbook
- **THEN** it gives the full absolute command for a dry run and the real run, states what each flag changes, and names the tests that verify the safety rules
