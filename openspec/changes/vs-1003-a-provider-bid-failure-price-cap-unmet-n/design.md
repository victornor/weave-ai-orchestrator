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

- **Text and structured fields, not one provider's sentence.** Match `price_cap_unmet`, `no_provider_under_bid`, `provider_capacity`, and a small capacity phrasal set (`no provider(s)? (available|found|under (the )?bid)`, `insufficient capacity`, `capacity exceeded`, `over capacity`). Checked against the recorded payload and its likely variants. A single exact-string match would miss the next phrasing of the same condition.
- **Drop the bare `capacity` token from the quota pattern, and check capacity ahead of quota.** The quota pattern at `process.ts:140` currently contains a bare `capacity` alternation, so `insufficient capacity`, `capacity exceeded` and `over capacity` already reach `provider_quota` (not retryable) before any capacity check. Two changes, taken together: (a) remove `capacity` from the quota alternation so it no longer claims these messages, and (b) run the specific capacity check *before* quota and auth, so a capacity/bid message is `provider_capacity` / `transient_upstream`. The capacity patterns are specific enough (`insufficient capacity`, `over capacity`, `capacity exceeded`, `no provider…`, `price_cap_unmet`, `no_provider_under_bid`) not to swallow a genuine quota message: `quota`, `billing`, `out of credits`, `insufficient credit`, `spending cap`, `usage limit` and `429` contain none of them, so they still classify `provider_quota`. Nothing in the tree keys on the bare `capacity` token, so dropping it changes only which family a capacity message gets — the point of this change. Design question for the reviewer: the alternative (keep `capacity` and put capacity ahead of quota) would leave a broad token in the quota pattern that can still capture a message before the specific check if ordering ever drifts; dropping it makes the two families disjoint.
- **`classifyError` text checks run before the exit-0 guard.** The guard exists so a clean exit with no recognised text stays `undefined` (the adapter then has nothing to report). Reorder to: capacity → quota → auth → stream-ended → tooling → (if exit 0, return `undefined`) → `exit_N`/unknown. This is what lets the claude path classify an `is_error` turn that exited 0, without changing any family the current order already assigns at a non-zero exit.
  - Quota and auth keep next priority after capacity, so a real limit or login message still wins over the generic paths; only a message carrying one of the specific capacity phrasings is diverted to `provider_capacity`.
  - Alternative rejected: change each adapter to pass `exitCode || 1`. It would fix claude but leave the classifier's own contract (exit 0 means "nothing to say") intact while the CLI said otherwise — the wrong place for the fix, and repeated per adapter.
- **Built-in runtime agrees.** `classifyHttp` currently maps a `400` carrying this payload to `invalid_request` / `tooling` (unretried); `classifyStreamError` happens to catch "try again" as upstream already, but not the structured code. Add the same capacity check to both, ahead of the 400/unknown paths, so the same response is classified identically on every runtime.
- **Attempt entry as `supervisor.action`.** The engine's `finalize` already has `f.record`. In the retry branch, before enqueuing the wake, record `supervisor.action` with `{ action: 'retry_scheduled', attempt, delayMs, code }` at `warn`. The transcript renders `supervisor.action` as a status line ("supervisor: retry scheduled — attempt 1 in 30s"), so it is visible without a new event type or renderer branch. Placed on the *failed* run, which is the run whose transcript is being read.
  - Alternative rejected: a plain `error` event with `retryable: true`. Some adapters already emit an `error` event; adding a second one per retry would duplicate and its wording ("error") reads as a second failure rather than a scheduled retry.

## Risks / Trade-offs

- A regex over capacity wording could over-match a tool's own stdout that mentions "capacity". `classifyError`/`classifyStreamError` only see a *failed* turn's error text and stderr, so a false match costs one retry, not data — the same trade VS-959 accepted.
- Reordering the exit-0 guard widens what an exit-0 failed turn can be classified as (stream-ended, tooling, etc.), not only capacity. That is closer to correct (the CLI said it failed), but it is a behaviour change beyond the recorded case; kept, because the alternative is a classifier that silently discards the only reason it was given.

## Migration Plan

None: no schema, config or API change. Shipped with the next release; the retry ladder and parking are unchanged.
