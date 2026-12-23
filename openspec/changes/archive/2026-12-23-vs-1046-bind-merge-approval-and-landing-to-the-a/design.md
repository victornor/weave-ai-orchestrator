## Context

Ticket service builds initial and replacement cards separately from configuration. GhForge.prState reads headRefOid but omits refs. mergeDone selects a PR again and accepts a method argument. Archive preparation and CI may separate approval and merge by multiple attempts.

## Goals / Non-Goals

Provide one verifiable chain from ticket delivery through decision and queue to completion. Keep project promotion approval separate. Never infer an override from a PR or authorize a promotion through a task. Preserve local delivery and existing CI gates.

## Decisions

1. Extend the forge state with structured GitHub JSON refs and repository evidence. Normalize project remote and PR identity, reject foreign or ambiguous sources, compare the actual source with the worker branch and its published revision. Resolve base via landingBranchOf. A null ticket branch inherits configuration. Never use the displayed label as evidence.
2. Share a verifier and card builder across transition and repair. Verify after draft readiness. Store a typed snapshot in decision target JSON and render all labels and context from it, including default destinations. Keep the existing correlation key. Bind the project method, rejecting conflicting caller overrides. A protected edge to main promotion stays under its own policy and authority.
3. Validate before committing an approve answer across human, relay and YOLO paths. Bind queued work to its specific grant, including equivalent persisted evidence for cardless autoMerge. Recheck current work product and intent after asynchronous reads. On detected drift invalidate the grant durably, halt queue retries and return to review with expected and observed details. Require a new decision even after restoration. Never retrofit existing approvals or reuse an older answered card. Transient read failures hold without granting permission.
4. Guard mergeDone before branch mutation and inside attemptArchiveThenMerge after checks. Persist daemon-generated archive or CI trigger SHAs against the grant with verified parentage across retries. Reject arbitrary descendants and unrecorded pushes. Pass the last verified SHA to gh pr merge --match-head-commit. Re-read merged identity and base before containment proof, cleanup or completion, including already-merged paths.

## Risks / Trade-offs

The installed gh help exposes a head precondition only. A base edit between final read and forge execution can still race. Recheck immediately, refuse contradictory completion and surface the discrepancy for intervention without retrying a merged PR. Extra forge reads may delay delivery on outages. Unbound legacy grants require new review. Use fake forges, fake gh and temporary repositories throughout.
