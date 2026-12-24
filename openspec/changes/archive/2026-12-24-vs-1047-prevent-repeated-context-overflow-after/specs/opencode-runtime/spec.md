## ADDED Requirements

### Requirement: OpenCode context rejection survives timeout
The adapter SHALL distinguish a definitive context-window rejection for the failed request from generic provider errors and timeouts. It SHALL retain available requested and maximum token counts separately from billable usage and last completed request context.

#### Scenario: Rejection followed by process timeout
- **WHEN** the current session reports a terminal context rejection and the process subsequently times out
- **THEN** the turn reports context exhaustion with available counts even if no step completed

#### Scenario: Ordinary timeout
- **WHEN** the process times out without a matching rejection, even if an earlier session overflowed
- **THEN** the turn remains a timeout and no context recovery starts

#### Scenario: Multiple completed requests
- **WHEN** two steps finish before another request exceeds the window
- **THEN** the observed context reflects the last completed input including cache reads and writes, and rejected tokens do not inflate usage
