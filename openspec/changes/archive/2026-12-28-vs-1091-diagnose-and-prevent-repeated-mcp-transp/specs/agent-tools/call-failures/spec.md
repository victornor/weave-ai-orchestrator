## ADDED Requirements

### Requirement: Correlated worker transport observations
The daemon SHALL correlate observable MCP request stages through HTTP completion or premature close by opaque request ID, distinguishing daemon and run age from elapsed request time. Diagnostics SHALL use bounded, allowlisted metadata and leave unobserved phases unknown.

#### Scenario: Concurrent calls share a run
- **WHEN** two calls overlap and one connection closes after response preparation but before finish
- **THEN** the traces distinguish the interrupted call from the finished one without asserting client receipt, commit or rollback from HTTP state

#### Scenario: Failure before a usable response
- **WHEN** an instrumented client encounters a transport exception, HTTP rejection, empty body, truncated response or invalid JSON
- **THEN** it distinguishes the observable failure class from a structured tool error without emitting bodies, headers, arguments, arbitrary names, raw exceptions or credentials

### Requirement: Bounded worker transport recovery
Worker calls SHALL recover from the reproduced transport fault within a finite budget. Only verified side-effect-free operations MAY be automatically retried, at most once for transient transport failure. Ambiguous mutations SHALL require reconciliation before any further attempt.

#### Scenario: Repeated read failure
- **WHEN** a verified safe read loses its response and recovery also fails
- **THEN** recovery stops within the original time budget and reports a sanitized failure without another attempt

#### Scenario: Lost write acknowledgement
- **WHEN** the connection fails during dispatch or after a mutation commits
- **THEN** no automatic replay occurs, a confirmed effect is reconciled to its original identity where available and an unverifiable outcome remains unknown

#### Scenario: Conclusive rejection
- **WHEN** a tool returns a validation, authorization or ownership conflict error
- **THEN** the existing rejection is preserved without transport retry or extra effects
