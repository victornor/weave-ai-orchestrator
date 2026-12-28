## 1. Forge mergeability evidence

- [x] 1.1 Add `mergeable?: boolean` to the forge PR state contract in `packages/plugin-sdk/src/index.ts` and map `mergeable` from `gh pr view` (`MERGEABLE` true, `CONFLICTING` false, absent/`UNKNOWN` undefined) in `packages/core/src/forge/gh.ts`; verify in `packages/core/src/forge/gh.test.ts` that `gh` is asked for `mergeable` and the mapping holds.
- [x] 1.2 Keep existing `prState` stubs compiling and unchanged in behavior (absence of `mergeable` means "not confirmed mergeable", so the rebase path still runs).

## 2. Mergeable stale fast path and post-push read-back

- [x] 2.1 In `packages/core/src/tickets/archive-before-merge.ts`, compute whether the scratch branch still needs an archive commit (no change, already archived, or skipped missing task change) and skip the rebase when it does not and forge evidence reports the PR open and `mergeable === true`; verify with a test that a clean PR behind base merges the approved head with no push and `mergePr` called with that head.
- [x] 2.2 In the same module, add the post-push head read-back: after a preparation push advancing the grant from A to B, poll `forge.prState` (bounded attempts, injectable delay/attempts) while the observed head is missing or an ancestor of B, verify once observed head is B, treat any unrelated observed head as `MergeDrift`, and return a new `head_pending` outcome when B is never observed; verify with tests for lagged archive push, lagged rebase push, untrusted third head, and read-back exhaustion preserving the grant.
- [x] 2.3 Map `head_pending` in `packages/core/src/tickets/service.ts` `mergeDone` to a retryable pending-landing error naming the pushed head, leaving the ticket in `merging` with its grant intact; verify by test that the ticket stays `merging`, `autoMerge`/grant are not cleared, and a retry under the same grant lands after the forge reports the head.

## 3. Live-head approval binding refresh

- [x] 3.1 Change `reviewBinding` in `packages/core/src/tickets/service.ts` to bind the source head from the forge's live `prState.headSha` rather than the primary clone's `refs/heads/<branch>` ref, while keeping repository, branch, base, open/draft, method and `expected`-binding checks; verify existing `merge-done`, `yolo`, `decisions` and draft-card tests still pass.
- [x] 3.2 Verify a regression test in `packages/core/src/tickets/` covering the stale-cache transition path: after a bounce leaves a stale `delivery.prHead` and/or stale local branch ref while the forge reports a newer live head, `transition(..., {to: 'in_review'})` succeeds and raises a `merge_approval` bound to the live head; `repairApprovals()` also raises a card bound to the live head; conflicting/closed/unreadable live evidence still refuses.
- [x] 3.3 Verify `transition(in_progress -> in_review)` does not reject with `merge_unverified` due to a cached delivery head when the live PR evidence is valid.

## 4. Single-approval landing regressions

- [x] 4.1 Add an end-to-end regression test using real ticket/decision services: a ticket with an approved merge at head A, an OpenSpec archive pending or a moved landing branch, lands under its existing approval when the daemon prepares and pushes B, with `forge.prState` lagging on the first reads; assert the ticket reaches `done`, no fresh `merge_approval` is created/superseded and no `merge_unverified` is thrown.
- [x] 4.2 Add coverage for a clean PR behind base landing under one approval with no branch rewrite.
- [x] 4.3 Add coverage for a conflict-resolution push: a genuinely conflicting branch is rejected back to the worker, the worker's resolved push yields a fresh approval bound to the resolved head, and a single approval then lands it without another card.
- [x] 4.4 Add coverage for queued multiple approvals: two approved tickets in the same project's queue land one after another, the second merges its own approved head without head churn (or prepares/archives once under its single approval when archive is pending), and each ticket has exactly one merge approval and no second card.

## 5. Documentation and validation

- [x] 5.1 Update `docs/PLAN.md` §11.4 landing description and `skills/weave-ai-worker/references/delivery.md` if the operator/worker contract text changed (behind-but-mergeable heads merge without rewrite; one approval covers daemon preparation push; stale local ref does not block card refresh); verify the docs match the implemented behavior.
- [ ] 5.2 Run `pnpm lint`, `pnpm typecheck` and the affected core test files, then the full suite once in the foreground and record both suite blocks in the report.
