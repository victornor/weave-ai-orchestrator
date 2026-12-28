# ticket-delivery/pull-request Specification

## Purpose
Defines how a ticket's pull request is opened: through the daemon's forge adapter as a draft, so the
opener is deterministic (workers cannot forget the draft flag or the work-product record), the base
is the ticket's effective landing branch, and only projects on `pr` delivery with a forge that can
open pull requests are served.

## Requirements

### Requirement: Opening a ticket's pull request is idempotent per branch

When an open pull request already exists for the ticket's branch, the daemon SHALL return that pull
request and record the work product for it, and SHALL NOT create a second pull request for the same
branch. The daemon SHALL NOT change the draft state of a pull request it did not open: an existing
non-draft pull request SHALL stay non-draft.

#### Scenario: A second call reuses the open pull request

- **WHEN** the tool is called twice for the same branch and the first call opened a draft
- **THEN** the second call returns the same pull request, creates no second one, and records no
  duplicate work product for a different URL

#### Scenario: A pre-existing non-draft pull request is not flipped to draft

- **WHEN** the branch already has an open, non-draft pull request and the tool is called
- **THEN** the tool returns it and leaves its draft state unchanged

### Requirement: The tool refuses anything but a pull-request-delivery project with a forge

When the ticket's project uses `local-branch` delivery, or no forge adapter that can open a pull
request is registered for it, the tool SHALL fail with a clear validation error that tells the worker
its delivery mode and that it should follow it. It SHALL NOT open a pull request by any other means,
and SHALL NOT shell out to a forge CLI as a hidden fallback.

#### Scenario: Local-branch delivery is refused

- **WHEN** the tool is called for a project whose `deliveryMode` is `local-branch`
- **THEN** it fails with a validation error naming the delivery mode, and no pull request is opened

#### Scenario: No forge adapter is refused

- **WHEN** the tool is called for a `pr`-delivery project with no registered forge that can open a
  pull request
- **THEN** it fails with a validation error, and nothing is opened and nothing is recorded

### Requirement: The daemon records the pull-request work product

On success — a pull request created or an existing one reused — the daemon SHALL record the ticket's
`pull_request` work product with the pull request's URL and title, so the ticket carries the link
whether or not the worker records one itself.

#### Scenario: The work product is recorded with the pull request

- **WHEN** the tool returns a pull-request URL
- **THEN** the ticket has a `pull_request` work product whose URL is that URL

### Requirement: Only pull requests the daemon lands itself are drafts

A pull request SHALL be created as a draft only when the daemon lands it without a human merge card: an
OpenSpec archive-backfill pull request. A ticket's own pull request opened through this tool, and a
pull request the daemon opens for a person to review and merge on the forge — a knowledge-repo switch
or knowledge delivery — SHALL be created non-draft, so the person reviewing it sees a mergeable pull
request with checks. A draft SHALL be brought out of draft by the landing path that merges it, never
by the opener.

#### Scenario: An archive-backfill pull request is a draft

- **WHEN** the daemon opens a pull request to backfill an OpenSpec archive
- **THEN** the forge adapter is asked to create it with `draft` true

#### Scenario: A human-merged knowledge pull request is not a draft

- **WHEN** the daemon opens a knowledge-repo switch or knowledge-delivery pull request for a person
  to merge
- **THEN** the forge adapter is asked to create it non-draft

### Requirement: A ticket's pull request is opened through the daemon, ready for review

The daemon SHALL offer a worker tool that opens the pull request for the ticket's own branch, using
the project's registered forge adapter. The pull request SHALL be created ready for review, not as a
draft, so that its checks start as soon as it exists. Its base SHALL be the ticket's effective landing
branch — its own `landingBranch` when it declares one, else its project's, else the repository
default — never the repository default when the two differ. Its title and body SHALL be the caller's,
with the ticket reference appended as the delivery skill already does.

#### Scenario: A ready pull request is opened against the landing branch

- **WHEN** a worker calls the tool for a ticket whose effective landing branch is `edge`, having
  pushed its branch
- **THEN** the forge adapter is asked to create a pull request for that branch with base `edge` and
  no draft flag

#### Scenario: The tool opens nothing without a pushed branch

- **WHEN** the worker calls the tool and the branch has not been pushed, so the forge cannot find it
- **THEN** the call fails with the forge's own error and reports it, without recording a work product

### Requirement: A merge approval is never raised for a draft pull request

When a ticket enters `in_review` and its open pull request is reported by the forge as a draft, the
daemon SHALL bring that pull request out of draft before it creates the `merge_approval`, so a human
is never shown a merge card for a pull request that cannot be merged. When the daemon cannot bring it
out of draft — the forge has no mark-ready capability, the call fails, or the pull request is still a
draft afterwards — the daemon SHALL refuse the `in_review` transition with an error naming the pull
request and the action required, and SHALL NOT create a merge approval. When the forge reports the
pull request is not a draft, when the ticket has no pull request, or when its project is `local-branch`,
behaviour for drafts SHALL be unchanged. An unreadable PR SHALL block approval. The same rule SHALL apply
when the daemon re-raises a stranded merge approval.

#### Scenario: A draft is corrected before the card

- **WHEN** a ticket's open pull request is a draft and the forge can mark it ready, and the ticket is
  transitioned to `in_review`
- **THEN** the daemon marks the pull request ready before creating the merge approval
- **AND** the ticket is `in_review` with an open merge approval pointing at that pull request

#### Scenario: An uncorrectable draft raises no card

- **WHEN** a ticket's open pull request is a draft and marking it ready fails, and the ticket is
  transitioned to `in_review`
- **THEN** the transition is rejected with an error naming the pull request
- **AND** the ticket is not `in_review`
- **AND** no merge approval is created for it

#### Scenario: A ready pull request is not touched

- **WHEN** a ticket's open pull request is not a draft, and the ticket is transitioned to `in_review`
- **THEN** the daemon does not ask the forge to mark it ready
- **AND** the merge approval is created as before

#### Scenario: A delivery without a pull request is unaffected

- **WHEN** a ticket on `local-branch` delivery, or with no pull-request work product, is transitioned
  to `in_review`
- **THEN** the merge approval is created as before

#### Scenario: The stranded-card repair applies the same rule

- **WHEN** the daemon repairs an `in_review` ticket that has no open merge approval, and its open pull
  request is a draft it cannot bring out of draft
- **THEN** it raises no merge approval for that ticket on that pass

### Requirement: Ticket merge authority binds to a verified pull request

For PR delivery the daemon SHALL resolve intent from the ticket landing override, otherwise the project landing branch, otherwise its default. It SHALL verify the project repository, PR identity, actual base against intent, and source repository, branch and head SHA against the live pull request evidence the forge reports. Normal and repaired approvals SHALL persist this identity and effective merge method and show the PR, source, revision, explicit destination and method. Missing, unreadable or conflicting evidence SHALL prevent authorization and give an actionable reason.

#### Scenario: Task inherits edge
- **WHEN** a task has no landing override and its project lands on edge but the PR targets main
- **THEN** no approval or merge is permitted even if the source is edge and a merge commit was requested

#### Scenario: Ordinary ticket
- **WHEN** the worker branch and revision match an open ready PR into the inherited edge branch
- **THEN** the card names edge and the verified source and revision, and unchanged approval permits the configured method

#### Scenario: Missing evidence
- **WHEN** a repair pass cannot establish the PR head or base
- **THEN** it issues no merge approval and retries verification on a later pass

### Requirement: Revalidate merge authority through completion

The daemon SHALL compare fresh evidence with intent and the authorized snapshot at approval and immediately before merging, including automated grants, retries and queue recovery. It SHALL pin the merge to the verified head. Only recorded daemon preparation commits derived from the approved revision may advance that head without review, and that advance SHALL be established from the post-push remote head reported by the forge. Absent proof SHALL block execution. Changed identity, destination, policy method or untrusted revision SHALL invalidate authority and require a fresh approval once consistent. Revalidation SHALL use live forge evidence and SHALL NOT be blocked by a stale cached delivery head or local branch ref left by an earlier daemon preparation push. Completion SHALL require matching merged PR evidence plus landing verification.

#### Scenario: Same commit retargeted
- **WHEN** the base changes from edge to main before answer or during a wait for checks
- **THEN** the stale card or queued grant cannot land the PR and restoring edge alone cannot revive that grant

#### Scenario: Revision replaced
- **WHEN** the source changes outside recorded daemon preparation after approval
- **THEN** the next attempt requires fresh review even under automatic execution

#### Scenario: Merge commit policy
- **WHEN** an explicitly authorized edge to main delivery matches the intended source and destination and requires a merge commit
- **THEN** only the displayed merge method is permitted and a squash override cannot replace it

#### Scenario: Unverified completion
- **WHEN** a legacy approval lacks binding evidence or the forge reports a merge into another branch
- **THEN** the daemon cannot credit delivery from that approval or from local containment alone

### Requirement: Entering review or repairing a card refreshes the approval binding from live pull request evidence

When a ticket transitions to `in_review` or the daemon repairs a stranded merge approval, the daemon
SHALL read the pull request's head, branch, base and repository from the forge's live evidence and
bind the merge approval to that live revision. A stale cached delivery head, a stale local branch ref
left behind by a daemon preparation push, or a pre-push head from an earlier landing attempt SHALL
NOT block the transition or the repair. The resulting card SHALL name the live head and be landable
under the normal approval flow. Live evidence that conflicts with intent — wrong base, closed pull
request, draft, missing head — SHALL still refuse or defer the card under the existing rules.

#### Scenario: A transition after a bounced landing raises a card for the live head

- **WHEN** an earlier landing attempt bounced, leaving a cached delivery head or local branch ref at
  the old head while the forge reports the pull request at the new head, and the ticket transitions
  to `in_review`
- **THEN** the transition succeeds and raises a merge approval bound to the forge's live head rather
  than rejecting with `merge_unverified`

#### Scenario: Stranded-card repair uses the live head

- **WHEN** an `in_review` ticket has no open merge approval and its cached delivery head or local
  branch ref is stale while the forge reports a live open pull request
- **THEN** the repair raises a merge approval bound to the forge's live head

#### Scenario: Conflicting live evidence still refuses

- **WHEN** the forge reports the pull request's base differs from the ticket's effective landing
  branch, or the pull request is closed, or its head cannot be read
- **THEN** the transition or repair raises no card and reports the actionable reason
