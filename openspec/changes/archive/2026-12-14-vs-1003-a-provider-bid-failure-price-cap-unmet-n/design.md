## Context

Two classifiers decide a failed turn's family. The CLI adapters (claude, codex, opencode, gemini, cursor, agy) call the shared `classifyError(exitCode, text)` in `packages/runtime-sdk/src/process.ts`; the built-in `weave` runtime classifies HTTP and stream failures through `classifyHttp` / `classifyStreamError` in `packages/agent/src/errors.ts`. `RETRYABLE` in `packages/core/src/runs/engine.ts` is `transient_upstream` and `resource`; a failure outside it never enters the ladder.

The recorded failure reaches the claude adapter as the `result` event's `result` text with `is_error` true, while the process exits 0. `classifyError` returns `undefined` immediately on `exitCode === 0`, so nothing looks at the text and the adapter falls to `{ code: 'runtime_error', family: 'unknown' }`. See proposal.md - Why.

## Goals / Non-Goals

**Goals**
- One family and code for the capacity/bid failure shape across every runtime, so the retry ladder runs wherever it appears.
- Behaviour-preserving exhaustion: the third failure still parks with the provider's words.

**Non-Goals**
- No change to the ladder timing, cap or the silence rules of session/planner/conductor notices (VS-959's rules stand).
- No new run status, event type or error enum value: `provider_capacity` is an error *code* (a free string, like `stream_ended`), and the attempt entry reuses the existing `supervisor.action` event.

## Decisions

- **Text and structured fields, not one provider's sentence, and no generic availability.** Match `price_cap_unmet`, `no_provider_under_bid`, `provider_capacity`, and a small capacity phrasal set (`insufficient capacity`, `capacity exceeded`, `capacity unavailable/limit`, `over capacity`, `no provider(s) under the bid`). Deliberately **not** a bare `capacity` and **not** generic `no providers available/found`: a permanent error carries those too ("No providers found for unknown model"), so they stay their own family. A single exact-string match would miss the next phrasing of the same condition; a bare token would misfire on a permanent one.
- **Drop the bare `capacity` token from the quota pattern; check capacity after quota, auth, model and request.** The quota pattern at `process.ts:140` contains a bare `capacity` alternation, so `insufficient capacity`, `capacity exceeded` and `over capacity` would reach `provider_quota`. Remove it. With that token gone, quota no longer swallows a capacity message, so the capacity check can safely run *after* the explicit quota, auth, model and request checks — which is what keeps a permanent "No providers found for unknown model" or an explicit quota/auth failure out of the retry ladder. Only a failure nothing else claims is read as capacity. Nothing in the tree keys on the bare `capacity` token, so dropping it changes only which family a capacity message gets.
- **`classifyError`: only the capacity check runs at a clean exit.** The guard exists so a clean exit with no recognised text stays `undefined` (the adapter has nothing to report). The claude path reports an `is_error` turn that exited 0 with the bid payload as text, so at `exitCode === 0` classify the capacity shape only and return `undefined` otherwise; every other text check (network, quota, auth, stream, tooling) stays behind the guard. The rejected alternative — run *all* text checks before the guard — widened the retry: `classifyError(0, "Unknown parameter: network")` would have become `transient_upstream` through the old network regex. At a non-zero exit the order is quota → auth → capacity → network → stream → tooling → `exit_N`/unknown; explicit signals win over the capacity phrases.
  - Alternative rejected: change each adapter to pass `exitCode || 1`. It would fix claude but leave the classifier's own contract (exit 0 means "nothing to say") intact while the CLI said otherwise — the wrong place for the fix, and repeated per adapter.
- **Built-in runtime agrees.** `classifyHttp` currently maps a `400` carrying this payload to `invalid_request` / `tooling` (unretried); `classifyStreamError` happens to catch "try again" as upstream already, but not the structured code. Add the same capacity check to both, ahead of the 400/unknown paths, so the same response is classified identically on every runtime.
- **Attempt entry as `supervisor.action`.** The engine's `finalize` already has `f.record`. In the retry branch, before enqueuing the wake, record `supervisor.action` with `{ action: 'retry_scheduled', attempt, delayMs, code }` at `warn`. The transcript renders `supervisor.action` as a status line ("supervisor: retry scheduled — attempt 1 in 30s"), so it is visible without a new event type or renderer branch. Placed on the *failed* run, which is the run whose transcript is being read.
  - Alternative rejected: a plain `error` event with `retryable: true`. Some adapters already emit an `error` event; adding a second one per retry would duplicate and its wording ("error") reads as a second failure rather than a scheduled retry.

## Risks / Trade-offs

- A regex over capacity wording could over-match a tool's own stdout that mentions "capacity". `classifyError`/`classifyStreamError` only see a *failed* turn's error text and stderr, so a false match costs one retry, not data — the same trade VS-959 accepted.
- Reordering the exit-0 guard widens what an exit-0 failed turn can be classified as (stream-ended, tooling, etc.), not only capacity. That is closer to correct (the CLI said it failed), but it is a behaviour change beyond the recorded case; kept, because the alternative is a classifier that silently discards the only reason it was given.

## Migration Plan

None: no schema, config or API change. Shipped with the next release; the retry ladder and parking are unchanged.
