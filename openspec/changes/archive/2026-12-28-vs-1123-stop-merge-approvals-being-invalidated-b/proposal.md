## Why

A human merge approval is bound to an exact PR head. During landing, the daemon itself rebases
and/or archives the ticket branch onto the moving landing branch, pushes a new head, and then
verifies the PR against a forge read that still reports the pre-push head. That fails as
`merge_unverified`, consumes the approval, returns the ticket to `in_review`, and raises a fresh
card for the new head. Every landing moves the landing branch, so the loop repeats endlessly and a
single human approval never lands the ticket. A second stuck state follows a bounce: raising or
repairing the next card reads a stale local branch ref / cached delivery head instead of the live
PR head, so `in_progress -> in_review` is rejected with `merge_unverified` and the ticket can never
get a fresh card.

## What Changes

- Verify a daemon preparation push (rebase/archive) against the post-push remote head, polling the
  forge read-back until it reports the pushed head, and record that head as the authorized
  preparation head so landing continues under the existing approval without a fresh card.
- Do not force a rebase when the PR is clean and mergeable on the approved head and no OpenSpec
  archive is pending; merge the approved head directly instead of churning the branch head.
- Serialize/cohere queued landings so each ticket's single approval covers its own daemon
  preparation push and no queued ticket creates head churn for another.
- Refresh the approval binding from live PR evidence on `in_review` transitions and stranded-card
  repair instead of a stale cached delivery head or local branch ref.
- Cover the flows with regression tests: clean PR behind base, pending archive, conflict-resolution
  push, queued approvals, and the stale-cache transition path, asserting one approval per ticket
  lands without a second card.
- Update the landing documentation and worker delivery guidance where the contract is described.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `ticket-delivery/archive-before-merge`: stale-but-mergeable branches are no longer rewritten solely
  for being behind; daemon preparation pushes are verified against the pushed head and land under
  the existing approval.
- `ticket-delivery/pull-request`: merge authority binds to live PR evidence, refreshes stale
  approval bindings on entering `in_review` or repairing a card, and records a daemon preparation
  head coherently.

## Impact

- `packages/core/src/tickets/archive-before-merge.ts` — mergeable-stale fast path and post-push
  head read-back.
- `packages/core/src/tickets/service.ts` — approval binding refresh on `in_review` and repair,
  prepared-head persistence, retryable head-not-observed outcome.
- `packages/core/src/forge/gh.ts`, `packages/plugin-sdk/src/index.ts` — expose forge mergeability
  evidence.
- Tests in `packages/core/src/tickets/` and `packages/core/src/forge/gh.test.ts`.
- `docs/PLAN.md` landing behaviour, and worker delivery references if affected.
