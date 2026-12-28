## MODIFIED Requirements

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

## ADDED Requirements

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
