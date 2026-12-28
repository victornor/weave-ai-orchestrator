## Context

VS-1060 revision 2 measured failures at worker ages 30.595 and 30.705 seconds after synchronized starts. An earlier review failed near the same age on a warm daemon. Reported durations vary. The truncated client cause leaves the clock and component unresolved. In packages/server/src/mcp.ts a stateless SDK transport prepares JSON per request and removes its abort listener at handoff. The Node adapter in daemon.ts can observe later socket events. Codex uses its own HTTP client. The Settings probe timeout does not control that client.

## Goals / Non-Goals

Identify and prevent a reproducible failure across worker calls, localize future interruptions and avoid duplicate effects. Preserve SDK rejection, existing tool envelopes, authorization and restart summary checks. Exclude global timeout increases, changes to external CLIs and a new cross-tool idempotency API.

## Decisions

1. Use an isolated loopback HTTP adapter and fake runtime with scratch state, two workspaces and stubbed forge/channel integrations. Exercise inbox, checkout, PR, ask, wake and KB operations repeatedly. Compare synchronized startup, staggered clients on a warm daemon and a scratch restart. Independently vary first-call delay and fresh versus reused connections. Run an uninjected baseline around the reported 10–16 s durations and 31 s age. Inject client expiry, per-call deadlines and shared server stalls separately as controls. Use controlled barriers and scaled clocks in CI. Capture actual client output before deriving fixtures. Prefer structured HTTP and socket events over matching error strings.
2. Correlate Node finish and premature close with route ingress, dispatch, encoding and handoff. Use one terminal observation, cleaning up listeners on either path. Record opaque IDs, build/runtime, timing, reuse, status and loop delay where observable. Keep client creation, deadline source, logical operation and commit markers in controlled probes when production cannot observe them. Never infer commit from handler return or receipt from finish. Keep success detail at debug and use fixed failure classes.
3. Compare which clock moves with the failure and isolate the responsible lifecycle or scheduling path with a failing regression before changing it. Fix that path at source and rerun the same matrix. Synthetic cutoffs alone cannot identify the deployed cause. If evidence is insufficient, report the gap and seek sanitized capture through the weaver before claiming prevention or changing contracts.
4. Bound any read recovery at the caller to one fresh attempt within the remaining deadline. Audit effects explicitly, including inbox consumption. Default unknown tools and mixed batches to unsafe. Never redispatch from the server. Align worker template and skill with reconciliation via authoritative state. Only a confirmed absence with no outstanding execution permits a bounded retry of an otherwise retryable write. Stop on conflict or uncertainty. Preserve existing keyed restart checks and pending external outcomes.

## Risks / Trade-offs

A third-party client may fail before ingress or after finish. Document these blind spots and compare client observations with server timings. Avoid leaking content by testing with sentinel values. Verify rejection, mid-dispatch interruption and post-commit loss against persisted counts and fake delivery counts. Exercise concurrent same-key submissions and changed input where existing contracts support them. A missing lookup leaves an unknown outcome and requires escalation.
