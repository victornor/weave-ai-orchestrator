## Context

A turn reporting auth failure enters gateRuntimeForLogin. Accounts records the failure and expiry in the workspace database. The gate pauses agents, retains wakes and opens a decision and incident. The supervisor calls recheckRuntimeLogin periodically and the usage route calls it manually. Both await accounts.refresh. The Claude account description can succeed despite a dead refresh token. Separately, engine.ts clears a gate on successful completion without checking when the turn began. ungateRuntime marks the credential verified, releases pauses, withdraws the decision, resolves the incident and announces recovery. Dispatch can then immediately claim the waiting work.

## Goals / Non-Goals

Distinguish current recovery from stale results using local evidence. Preserve the existing manual route and the 15-minute protection against repeated probe releases. Exclude live operations, additional authentication attempts, changes to OAuth handling and incident suppression.

## Decisions

1. Reproduce with separate scratch workspace databases and runtime homes, fake Claude expiry files and controlled adapter responses. Hold a turn or probe open across a failure with a deferred promise. Check actual queued work and notifications. Timing alone cannot identify the December recovery source.
2. For demonstrated races, compare a workspace-local Claude failure generation captured before launch or re-check with the current one immediately before synchronous release. Advance it on every auth failure including repeats, retaining it across recovery to distinguish later outages. Existing workspace meta storage avoids schema changes and timestamp ties. Reject stale or duplicate releases before any side effects. A delay would leave the ordering problem intact.
3. Exercise the missing-baseline and unknown-expiry fallbacks in accounts.ts with the real Claude reader. Require positive change evidence for periodic Claude release and revalidate it after the probe. Preserve existing behavior for runtimes without expiry support. Use structured account results throughout, with no CLI output matching.
4. Only implement defects observed in the isolated reproduction. If evidence supports only external credential failure, document the result and route the no-change outcome to the weaver.

## Risks / Trade-offs

- A legacy gate lacking a baseline may need an operator re-check. Keep that route available.
- Even changed expiry and a successful description cannot guarantee the next turn authenticates. A genuine repeat failure must immediately pause and report again. Verify the periodic release lockout independently.
- Independent workspace state must remain isolated even when runtime names coincide. Test with distinct credentials and verify the unaffected workspace retains its own gate and history.
