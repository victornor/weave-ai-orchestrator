# run-recovery Specification

## Purpose
A turn that dies mid-stream with `{"message":"The stream ended before completion.","type":"api_error"}` is recorded `failed` with `errorFamily: unknown`. `RETRYABLE` (`packages/core/src/runs/engine.ts`) is `transient_upstream` and `resource`, so the turn is lost. Six turns since 2026-10-18 (V OFM workspace), always in pairs, always the same message; the 2026-11-02 pair hit a planner, so a human mid-conversation lost their turn. The session recovered by itself minutes later: the condition is transient.

## Requirements

### Requirement: A mid-stream termination is a transient upstream failure

A runtime failure whose text says the response stream ended, closed or was terminated before completion (including the recorded `{"message":"The stream ended before completion.","type":"api_error"}`) SHALL be classified `transient_upstream` with code `stream_ended` and SHALL enter the automatic retry ladder. A failure of any other shape, including an unrecognised non-zero exit, SHALL keep its existing classification and SHALL NOT be retried because of this requirement. A usage-limit or authentication message SHALL keep its own family even if it also mentions a stream.

#### Scenario: The recorded payload is retried

- **WHEN** a turn fails with the message `The stream ended before completion.` and type `api_error`
- **THEN** the run's error family is `transient_upstream`, its code is `stream_ended`, and a retry wake is scheduled

#### Scenario: An unrelated failure is not retried

- **WHEN** a turn fails with an unrecognised error and a non-zero exit
- **THEN** its family stays `unknown` and no retry is scheduled

### Requirement: A retried stream drop is silent once and visible when it repeats

For a session, planner or conductor turn the first `stream_ended` failure in a retry chain SHALL post no notice to the conversation. A second consecutive `stream_ended` failure SHALL post one plain-language notice that the connection dropped again and the turn is being retried. A retry SHALL NOT post an answer the turn had already posted before the stream died.

#### Scenario: First drop

- **WHEN** a planner turn fails with `stream_ended` and a retry is scheduled
- **THEN** the plan thread receives no notice

#### Scenario: Second consecutive drop

- **WHEN** the retry of that turn also fails with `stream_ended` and another retry is scheduled
- **THEN** the plan thread receives exactly one notice saying the connection dropped again

#### Scenario: Answer already posted

- **WHEN** a turn posted its answer and then failed with `stream_ended`
- **THEN** the thread still holds that answer once and no failure notice is added

### Requirement: A provider capacity or bid failure is a retryable transient upstream failure

A runtime failure that reports the provider could not route or price the request — including the recorded `{"message":"The model provider could not process this request. Check the request, then try again or use another model.","type":"price_cap_unmet","code":"no_provider_under_bid"}` — SHALL be classified `transient_upstream` with code `provider_capacity` and SHALL enter the automatic retry ladder, whether the message arrives as an HTTP error body or as a stream error. A provider error of any other shape — including a genuine bad request or unknown model (even one that says `No providers found for unknown model`), or an explicit usage-limit, quota or authentication message — SHALL keep its existing classification and SHALL NOT be retried because of this requirement; explicit model, request, quota and authentication signals SHALL win over generic availability wording. A clean process exit with an unrecognised error text SHALL NOT become a retryable failure: only the capacity/bid shape is classified when the process exited cleanly yet the runtime reported an error.

#### Scenario: The recorded payload is retried

- **WHEN** a turn fails with the message `The model provider could not process this request. Check the request, then try again or use another model.` and type `price_cap_unmet` / code `no_provider_under_bid`
- **THEN** the run's error family is `transient_upstream`, its code is `provider_capacity`, and a retry wake is scheduled

#### Scenario: A clean process exit does not hide it

- **WHEN** the runtime process exits 0 but reports the recorded bid failure as its turn error
- **THEN** the failure is still classified `provider_capacity` / `transient_upstream` and is retried, rather than falling to an unknown runtime error

#### Scenario: An unrelated provider error is not retried

- **WHEN** a turn fails with a non-retryable provider error such as an unknown parameter or an unknown model
- **THEN** its family is unchanged and no retry is scheduled

#### Scenario: A permanent "no providers found for unknown model" is not capacity

- **WHEN** a failure says `No providers found for unknown model` (a 404 or a 400 model error)
- **THEN** it is classified as a model error and is not retried

#### Scenario: A clean exit does not widen the retry

- **WHEN** a runtime process exits 0 but its error text mentions `network`, `quota` or authentication without the capacity/bid shape
- **THEN** it is not turned into a retryable failure

#### Scenario: A quota message keeps its family

- **WHEN** a failure carries a genuine provider-quota signal (an exhausted credit balance, `insufficient credit`, `billing`, or a `429` / `usage limit` message), even alongside price or capacity wording
- **THEN** it is classified as a provider-quota failure and not as `provider_capacity`

#### Scenario: A capacity message is not mistaken for a quota message

- **WHEN** a failure says `insufficient capacity`, `capacity exceeded`, `over capacity` or `no provider under the bid`
- **THEN** it is classified `provider_capacity` / `transient_upstream`, not `provider_quota`

### Requirement: A scheduled retry is visible in the failed run's transcript

When the daemon schedules an automatic retry of a failed turn, it SHALL record an attempt entry on the failed run naming the attempt number, the backoff delay and the failure code, so a later investigation can see from the run transcript that the retry happened. Recording the entry SHALL NOT change the retry ladder's timing, cap or exhaustion behaviour.

#### Scenario: A retried turn records the attempt

- **WHEN** the daemon schedules the first automatic retry of a run that failed with `provider_capacity`
- **THEN** the failed run's transcript shows one attempt entry naming attempt 1, the 30 s delay and the `provider_capacity` code

#### Scenario: Exhaustion stays unchanged

- **WHEN** the retry cap is already spent
- **THEN** no retry is scheduled and the run fails and parks for a human exactly as before

### Requirement: Bounded handoff after OpenCode worker context exhaustion
The daemon SHALL prevent reuse of an exhausted OpenCode worker session and allow at most one automatic fresh-session handoff per unresolved overflow episode. It SHALL preserve the worker, ticket, model, worktree, prior run history and outstanding inputs across restart.

#### Scenario: Recovery pending at restart
- **WHEN** an overflow is recorded and the daemon restarts before the recovery wake runs
- **THEN** one replacement turn receives bounded progress and input references without the failed session or full transcript
- **AND** a successful turn ends the episode and normal session resume works again

#### Scenario: Recovery cannot proceed
- **WHEN** a safe handoff cannot be constructed or the replacement also exceeds the limit
- **THEN** the worker stops with a visible blocker identifying the latest failure and how to reduce the input before retrying
- **AND** no automatic retry or restart replays either exhausted session

### Requirement: Worker failure reporting follows execution order
Worker lookup and failure notifications SHALL identify the same latest failed attempt when it is the worker's most recent run. Reported durations SHALL never be negative.

#### Scenario: Clock moves backwards
- **WHEN** a later worker turn fails with wall timestamps earlier than its predecessor and finishes before its recorded start
- **THEN** lookup returns the later turn's run ID and failure matching its event
- **AND** elapsed time is nonnegative or unavailable
