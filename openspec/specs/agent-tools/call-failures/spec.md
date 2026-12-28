# agent-tools/call-failures Specification

## Purpose
Preserve actionable Weave tool errors and help operators locate failures without leaking content or replaying writes.

## Requirements

### Requirement: Structured results for dispatched tools
The server SHALL return matching JSON in the first text block and structuredContent with isError true for handled tool failures, including failures preparing a result while the response channel remains usable.

#### Scenario: Invalid read or send
- **WHEN** a well-formed tools/call fails tool input validation for a read or human send
- **THEN** both representations contain the same ok=false envelope with the existing validation code and retryability and no outbound delivery occurs

#### Scenario: Result cannot be encoded
- **WHEN** a dispatched tool returns a value that cannot be serialized
- **THEN** the server returns a fixed non-retryable error indicating that effects may have occurred and excludes the offending data

### Requirement: Safe failure attribution
The MCP endpoint SHALL distinguish handled failures, result preparation failures and observable transport or protocol failures using bounded diagnostic fields. It SHALL never replay a tool on failure.

#### Scenario: Interrupted send
- **WHEN** the server observes an abort after a human send starts
- **THEN** diagnostics identify the interruption and dispatch stage without asserting delivery or initiating another send

#### Scenario: Request rejected before dispatch
- **WHEN** the MCP transport rejects a malformed request before dispatch
- **THEN** protocol rejection semantics are preserved and diagnostics distinguish rejection from tool failure

#### Scenario: Sensitive inputs
- **WHEN** a call contains sensitive arguments, headers, result data, arbitrary tool names or exception messages
- **THEN** new diagnostic records exclude those values and use only approved metadata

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
