## ADDED Requirements

### Requirement: A provider capacity or bid failure is a retryable transient upstream failure

A runtime failure that reports the provider could not route or price the request — including the recorded `{"message":"The model provider could not process this request. Check the request, then try again or use another model.","type":"price_cap_unmet","code":"no_provider_under_bid"}` — SHALL be classified `transient_upstream` with code `provider_capacity` and SHALL enter the automatic retry ladder, whether the message arrives as an HTTP error body or as a stream error, and whether or not the runtime process itself exited cleanly. A provider error of any other shape, including a genuine bad request such as an unknown parameter or an unknown model, SHALL keep its existing non-retryable classification and SHALL NOT be retried because of this requirement. A usage-limit, quota or authentication message SHALL keep its own family even if it also mentions capacity or price.

#### Scenario: The recorded payload is retried

- **WHEN** a turn fails with the message `The model provider could not process this request. Check the request, then try again or use another model.` and type `price_cap_unmet` / code `no_provider_under_bid`
- **THEN** the run's error family is `transient_upstream`, its code is `provider_capacity`, and a retry wake is scheduled

#### Scenario: A clean process exit does not hide it

- **WHEN** the runtime process exits 0 but reports the recorded bid failure as its turn error
- **THEN** the failure is still classified `provider_capacity` / `transient_upstream` and is retried, rather than falling to an unknown runtime error

#### Scenario: An unrelated provider error is not retried

- **WHEN** a turn fails with a non-retryable provider error such as an unknown parameter or an unknown model
- **THEN** its family is unchanged and no retry is scheduled

#### Scenario: A quota message keeps its family

- **WHEN** a failure carries a genuine provider-quota signal (an exhausted credit balance, `insufficient credit`, `billing`, or a `429` / `usage limit` message), even alongside price or capacity wording
- **THEN** it is classified as a provider-quota failure and not as `provider_capacity`

#### Scenario: A capacity message is not mistaken for a quota message

- **WHEN** a failure says `insufficient capacity`, `capacity exceeded`, `over capacity` or `no providers available`
- **THEN** it is classified `provider_capacity` / `transient_upstream`, not `provider_quota`

### Requirement: A scheduled retry is visible in the failed run's transcript

When the daemon schedules an automatic retry of a failed turn, it SHALL record an attempt entry on the failed run naming the attempt number, the backoff delay and the failure code, so a later investigation can see from the run transcript that the retry happened. Recording the entry SHALL NOT change the retry ladder's timing, cap or exhaustion behaviour.

#### Scenario: A retried turn records the attempt

- **WHEN** the daemon schedules the first automatic retry of a run that failed with `provider_capacity`
- **THEN** the failed run's transcript shows one attempt entry naming attempt 1, the 30 s delay and the `provider_capacity` code

#### Scenario: Exhaustion stays unchanged

- **WHEN** the retry cap is already spent
- **THEN** no retry is scheduled and the run fails and parks for a human exactly as before
