## 1. Classification

- [x] 1.1 In `classifyError` (`packages/runtime-sdk/src/process.ts`): remove the bare `capacity` token from the quota alternation (line ~140), add the specific provider capacity/bid pattern ahead of quota and auth (code `provider_capacity`, family `transient_upstream`, provider text kept), and move the text checks ahead of the `exitCode === 0` guard so an `is_error` turn that exited 0 is still classified. Verify with `pnpm vitest run packages/runtime-sdk`
- [x] 1.2 Classifier tests in `packages/runtime-sdk/src/process.test.ts` from the recorded payload and its variants: the recorded `price_cap_unmet` / `no_provider_under_bid` body is `provider_capacity` / `transient_upstream` at exit 1 and at exit 0; `insufficient capacity`, `capacity exceeded`, `over capacity`, `no provider under the bid` are `provider_capacity` (not `provider_quota`); a permanent `No providers found for unknown model` is a model error and the exit-0 exception applies only to the capacity shape (`classifyError(0, 'Unknown parameter: network')` stays undefined); a genuine quota message (`insufficient credit`, `billing`, `out of credits`, `spending cap`, `429`, `usage limit`) is still `provider_quota`; an unknown-parameter or unknown-model message keeps its family; an unrecognised non-zero exit still falls to `exit_N` / `unknown`. Verify the new cases pass
- [x] 1.3 Add the same capacity check to `classifyHttp` and `classifyStreamError` (`packages/agent/src/errors.ts`) ahead of the quota, `400`/invalid-request and `unknown` paths, and test both in `packages/agent/src/errors.test.ts` (capacity → `provider_capacity`, a real quota body still `provider_quota`). Verify with `pnpm vitest run packages/agent`

## 2. Retry visibility

- [x] 2.1 In `finalize` (`packages/core/src/runs/engine.ts`), when a retry is scheduled, record a `supervisor.action` event on the failed run with `{ action: 'retry_scheduled', attempt, delayMs, code }` at `warn`, before the wake is enqueued. Verify a transcript test shows the "retry scheduled" status line for the failed run
- [x] 2.2 Engine tests in `packages/core/src/runs/engine.test.ts`: a `provider_capacity` failure schedules a retry and records exactly one `supervisor.action` attempt entry naming attempt 1 and the 30 s delay; a non-retryable failure schedules none and records no attempt entry; exhaustion still parks for a human with no attempt entry. Verify with `pnpm vitest run packages/core`

## 3. Verification

- [ ] 3.1 Run `pnpm lint && pnpm typecheck` and the full `pnpm test`, confirming both suite blocks (core/server and UI) are green
