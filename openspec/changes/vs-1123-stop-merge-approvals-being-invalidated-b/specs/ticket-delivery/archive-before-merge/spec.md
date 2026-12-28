## MODIFIED Requirements

### Requirement: A merely stale branch is updated by the daemon; only a real conflict is sent back to the worker

When the ticket's branch is not a fast-forward descendant of the current tip of its effective landing
branch — because another ticket landed since the worker last synced — the daemon SHALL attempt to
rebase the branch onto that current tip itself, in a scratch location, before archiving or pushing
anything, unless the branch carries no pending OpenSpec archive and the forge reports the pull
request mergeable on the approved head, in which case the daemon SHALL NOT rewrite the branch and
SHALL merge the approved head directly. When that rebase applies cleanly, the daemon SHALL proceed
with the now-current branch without involving the worker. When the rebase produces a conflict the
daemon cannot resolve, the daemon SHALL reject the landing request without archiving or pushing
anything, and SHALL say so in terms the worker can act on: that its branch conflicts with the current
landing branch and it must re-sync and resolve the conflict itself.

#### Scenario: Another ticket landed but nothing conflicts

- **WHEN** a worker requests landing for a ticket whose branch was synced to a landing-branch tip that
  is no longer current, and the branch needs a daemon preparation step or is not mergeable as-is, and
  rebasing it onto the current tip applies with no conflicts
- **THEN** the daemon rebases the branch itself and continues the sequence without a worker round-trip

#### Scenario: A real conflict is sent back to the worker

- **WHEN** a worker requests landing for a ticket whose branch, rebased onto the current landing-branch
  tip, produces a conflict
- **THEN** the request is rejected before any archive or push is attempted, the rejection says the
  branch conflicts and must be re-synced by the worker, and the ticket is not merged and does not reach
  `done`

## ADDED Requirements

### Requirement: A merely stale mergeable branch is not rewritten

When a ticket's approval is bound to a head and its branch is behind the current landing-branch tip,
but the branch carries no pending OpenSpec archive (it has no change, its change is already archived
on the branch, or a task ticket's bound change is absent and the archive is skipped) and the forge
reports the pull request open and mergeable at the approved head, the daemon SHALL merge that
approved head as it stands. It SHALL NOT rebase the branch, push a new head, or require a fresh
approval solely because the landing branch advanced. This SHALL hold for queued approvals after
earlier landings have moved the landing branch, so each approved ticket still lands on its single
approval.

When the branch carries a pending OpenSpec archive, or the forge does not report it mergeable, the
daemon SHALL prepare the branch as before — rebase onto the current landing tip when stale, then
archive, then push — instead of merging it untouched.

#### Scenario: Clean PR behind base merges the approved head untouched

- **WHEN** a ticket's pull request is approved at head A, the landing branch advances, the branch has
  no pending archive, and the forge reports the pull request mergeable
- **THEN** the daemon merges head A without rebasing or pushing, the ticket reaches `done`, and no
  new head or approval card is produced

#### Scenario: Queued approvals do not churn each other's heads

- **WHEN** two approved tickets with mergeable pull requests wait in the project's merge queue and the
  first one's landing moves the landing branch
- **THEN** the second ticket merges its own approved head without a rewrite and without a fresh card,
  so one approval per ticket lands it

#### Scenario: A pending archive still prepares the head

- **WHEN** a ticket's branch is behind the landing branch and its OpenSpec change is still pending on
  the branch
- **THEN** the daemon rebases and archives it onto the current tip and pushes the prepared head, as
  before

### Requirement: A daemon preparation push is verified against its pushed head and lands under the existing approval

When daemon preparation (a clean rebase and/or the OpenSpec archive) produces head B from the
approved head A and pushes it to the ticket's branch, the daemon SHALL verify the result after the
push completes by reading the forge's pull-request evidence until the observed head equals B, with a
bounded read-back that retries while the forge still reports a prior head derived from A (or reports
no head yet). Once the forge reports B, the daemon SHALL record B as the authorized prepared head and
continue the merge under the existing approval. It SHALL NOT reject its own push as
`merge_unverified`, consume the approval, or raise a new approval card merely because preparation
changed the head.

An observed head that is not derived from the approved revision or a recorded daemon preparation
SHALL still be treated as untrusted drift and invalidate authority as before. If the bounded
read-back does not observe B, the daemon SHALL leave the existing approval in place and report the
landing as retryable rather than failing it as unverified drift.

#### Scenario: An archive push whose forge read lags lands under the existing approval

- **WHEN** a ticket is approved at head A, its OpenSpec archive is pending, and the daemon pushes the
  prepared head B, while the first forge reads still report A before reporting B
- **THEN** the daemon waits for the read-back to report B, lands the pull request under the existing
  approval, finishes the ticket, and raises no fresh approval card

#### Scenario: A rebase push whose forge read lags lands under the existing approval

- **WHEN** a ticket is approved at head A, the daemon rebases it onto the moved landing branch,
  produces and pushes head B, and the forge briefly still reports A
- **THEN** the landing completes under the existing approval without `merge_unverified` and without a
  second card

#### Scenario: An untrusted head after approval still invalidates authority

- **WHEN** after approval the pull request's head moves to a commit that is neither the approved head
  nor derived from a recorded daemon preparation
- **THEN** the daemon rejects the landing as unverified drift and requires a fresh approval

#### Scenario: A forge that never reports the pushed head leaves the approval intact for retry

- **WHEN** the daemon pushed preparation head B and the forge's bounded read-back never reports B
- **THEN** the landing is reported as retryable, the ticket stays `merging`, and the existing
  approval and bound preparation head remain in place for the next attempt
