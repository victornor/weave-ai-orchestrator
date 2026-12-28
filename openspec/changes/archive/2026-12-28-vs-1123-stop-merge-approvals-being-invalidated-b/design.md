## Context

See `proposal.md` for the incident and the acceptance criteria. Two mechanisms in the current
landing path cause the loop and the stuck state:

- `attemptArchiveThenMerge` (`packages/core/src/tickets/archive-before-merge.ts`) rebases a stale
  branch, archives, pushes the new head, calls `authority.advance(newHead)` (which persists the
  grant's bound SHA), and immediately calls `authority.verify(await forge.prState(...))`. The forge
  read can still report the pre-push head. `verifyPr` then sees binding `sha = newHead` against
  `state.headSha = oldHead` and throws `MergeDrift`, which `mergeDone` turns into
  `invalidateGrant` → back to `in_review` → fresh card.
- `reviewBinding` (`packages/core/src/tickets/service.ts`) resolves the local branch ref
  `refs/heads/<branch>` in the primary clone and requires it to equal the live PR head. A daemon
  preparation push comes from a detached scratch worktree and updates only the remote branch, so
  the local ref stays at the pre-push head. The next `in_review` transition and
  `repairApprovals()` both re-run that comparison and fail with `merge_unverified`, so no fresh
  card can be produced.

## Goals / Non-Goals

**Goals:**
- One human approval lands a ticket even when the daemon itself prepares a new head (rebase and/or
  OpenSpec archive) during landing.
- No head churn for a stale branch that is mergeable as approved and needs no archive work.
- Stale local/cached head state never blocks raising or repairing a merge approval; live PR
  evidence is authoritative.
- Untrusted revisions still invalidate authority.

**Non-Goals:**
- Changing the merge queue ordering or concurrency policies.
- Moving archive/rebase preparation before the approval card (rejected: the landing branch keeps
  moving while a card waits, so preparation before the card would still go stale before landing).
- Changing land-then-promote or archive-backfill behavior except through the shared helper.

## Decisions

### 1. Live PR evidence is the binding source for cards and repairs

`reviewBinding(ticket, expected?)` SHALL derive the source head SHA from the forge's live
`prState.headSha` and verify the branch name, repository, base, open/draft state and method with
`verifyPr`, instead of requiring the primary clone's local branch ref to match. The local ref is
not updated by the daemon's scratch preparation push and is therefore an unreliable cache of the
remote branch. `expected` (when a card is being answered) still pins the approved SHA, so a
revision change after approval still refuses and supersedes the card.

Alternatives considered: fetching and fast-forwarding the local branch ref inside `reviewBinding`
(extra network write, still racy, and unnecessary for the authorization decision); reading
`delivery.prHead` (stale by definition — it is what broke the transition).

### 2. Skip the rebase when the PR is mergeable and no archive is pending

Expose GitHub's `mergeable` field on `ForgeAdapter.prState` (`MERGEABLE` → true, `CONFLICTING` →
false, `UNKNOWN` → undefined). In `attemptArchiveThenMerge`, compute whether the branch still needs
an archive commit. When it does not (no bound change, change already archived on the branch, or a
task's missing change is skipped) and the forge reports the PR open and `mergeable === true`,
merge the approved head without rebasing or pushing. A branch is still rebased when it carries a
pending archive (the archive must be rebuilt against the current landing tip's specs) or when the
forge does not report it mergeable, keeping conflict detection intact.

Alternative considered: auto-rebase/archive before showing the card. Rejected because the landing
branch moves while the card waits, recreating the same race on every later landing and adding a
network write to card creation.

### 3. Post-push head read-back with bounded retry, and retryable handling

After the daemon pushes preparation head B from pre-push head A:

1. Record B in the grant binding (`authority.advance(B)`) — it is derived from the approved
   revision and was guarded by the pre-push `authority.verify` at A and the
   `--force-with-lease` on A.
2. Read forge evidence and compare its head to B. While the observed head is missing or is an
   ancestor of B in the scratch repository (for example A, the pre-push head), poll again with a
   bounded attempt count and delay. Once the observed head equals B, run `authority.verify` on
   that evidence and continue to the checks/merge steps.
3. An observed head that is neither B nor an ancestor of B is untrusted: verify immediately and
   let `MergeDrift` invalidate the grant as today.
4. If the bounded read-back never observes B, do not invalidate the grant. Return a new
   `head_pending` outcome, which `mergeDone` maps to a retryable `merge_checks_pending`-class error
   with an accurate message; the ticket stays `merging` with the grant bound to B so the next
   attempt resumes.

Poll attempts/delay are named constants and injectable through the attempt options for tests (zero
delay in unit tests).

### 4. Single approval across queued landings

The merge queue and `serialize(project.id, ...)` already serialize the exclusive landing steps.
Decision 2 removes cross-ticket head churn for mergeable PRs; Decision 3 keeps a ticket's own
archive/rebase push under its existing grant. No separate approval card is raised because
`invalidateGrant` is only called for `MergeDrift`, never for a visible preparation push, a pending
head read-back, or pending checks.

### 5. Documentation

Update `docs/PLAN.md` §11.4 landing description and the worker delivery reference
(`skills/weave-ai-worker/references/delivery.md`) where it tells a worker about daemon preparation
pushes, so the single-approval and behind-but-mergeable behavior is documented for operators and
workers.

## Risks / Trade-offs

- **Forge lag longer than the read-back bound** → landing returns retryable pending, keeps the grant
  and ticket in `merging`; a retry reads the now-updated head and merges. No approval is consumed.
- **Mergeable reported but branch protection still refuses the merge** (e.g. "require branches up to
  date") → `gh pr merge` failure surfaces as before; the fast path is only taken when the forge
  explicitly reports mergeable, and the existing failure path applies.
- **Dropping the local-ref head check** → authorization still requires the forge's PR branch,
  repository, base, method and approved SHA to match; the daemon only ever pushed to that branch,
  so local staleness was never evidence of a different revision.
- **Pending archive still rebases** → preserves spec correctness (archiving against current landing
  specs); the post-push read-back ensures it lands under the same approval rather than looping.
