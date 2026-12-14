## Why

A provider capacity/bid failure — `{"message":"The model provider could not process this request. Check the request, then try again or use another model.","type":"price_cap_unmet","code":"no_provider_under_bid"}` — is recorded `failed` with `errorCode: runtime_error`, `errorFamily: unknown`. `RETRYABLE` (`packages/core/src/runs/engine.ts`) is `transient_upstream` and `resource`, so the retry ladder never runs and the turn dies. Four turns in 14 hours on 2026-12-13/14, two of them the weaver's own wakes just after a daemon restart, so captain saw nothing until a later digest wake happened to work. Every retry succeeded on its own: `no_provider_under_bid` is a momentary routing/price condition, not a bad request — this is the same misclassification shape VS-959 fixed for a dropped stream.

Cause: `classifyError` (`packages/runtime-sdk/src/process.ts`) knows no pattern for it, so it falls to the adapter's `runtime_error` / `unknown` fallback. For the claude runtime the payload arrives in the `result` event (`is_error`, `result` = the JSON above), which `events.ts` records as `errorMessage` and the adapter feeds to `classifyError` — and because that turn exits 0 with `is_error`, `classifyError` returns `undefined` before any text is looked at.

## What Changes

- `classifyError` classifies a provider capacity / bid failure as `transient_upstream` with code `provider_capacity`, keeping the provider's text as the message. Matched on the structured fields (`price_cap_unmet`, `no_provider_under_bid`, `provider_capacity`) and the small family of capacity phrasings around them, ahead of the quota and auth patterns (the bare `capacity` token is dropped from the quota pattern so a real capacity message is not read as a quota one; a genuine limit or login message still keeps its family). The text check runs even when the turn exited 0 but the CLI reported an error, which is the path that produced `runtime_error`/`unknown`.
- The same provider response is classified the same way on the built-in `weave` runtime: `classifyHttp` and `classifyStreamError` (`packages/agent/src/errors.ts`) map `price_cap_unmet` / `no_provider_under_bid` to `provider_capacity` / `transient_upstream` rather than `invalid_request`/`unknown`, so every runtime agrees on it.
- The existing retry ladder (30 s / 2 min / 10 min, max 3) then retries it. Nothing else in the ladder changes; `unknown` and `tooling` failures stay unretried.
- Retry visibility: when the engine schedules a retry it records a `supervisor.action` entry (`action: retry_scheduled`, attempt, delay, code) on the failed run, so the run transcript shows the attempt happened even if the retry later succeeds.
- When the cap is exhausted the current behaviour is unchanged: the run fails and the worker/weaver parks for a human with the provider's words visible.

## Capabilities

### New Capabilities
- (none)

### Modified Capabilities
- `run-recovery`: a provider capacity / bid failure is a retryable transient upstream failure, and a scheduled retry is visible in the failed run's transcript.

## Impact

`packages/runtime-sdk/src/process.ts` (+ test, + fixture of the recorded payload), `packages/agent/src/errors.ts` (+ tests), `packages/core/src/runs/engine.ts` (+ tests). No schema, API or enum change.
