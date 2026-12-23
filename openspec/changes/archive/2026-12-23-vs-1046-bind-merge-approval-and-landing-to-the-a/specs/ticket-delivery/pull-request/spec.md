## MODIFIED Requirements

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

## ADDED Requirements

### Requirement: Ticket merge authority binds to a verified pull request

For PR delivery the daemon SHALL resolve intent from the ticket landing override, otherwise the project landing branch, otherwise its default. It SHALL verify the project repository, PR identity, actual base against intent, and source repository, branch and head SHA against the ticket delivery. Normal and repaired approvals SHALL persist this identity and effective merge method and show the PR, source, revision, explicit destination and method. Missing, unreadable or conflicting evidence SHALL prevent authorization and give an actionable reason.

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

The daemon SHALL compare fresh evidence with intent and the authorized snapshot at approval and immediately before merging, including automated grants, retries and queue recovery. It SHALL pin the merge to the verified head. Only recorded daemon preparation commits derived from the approved revision may advance that head without review. Absent proof SHALL block execution. Changed identity, destination, policy method or untrusted revision SHALL invalidate authority and require a fresh approval once consistent. Completion SHALL require matching merged PR evidence plus landing verification.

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
