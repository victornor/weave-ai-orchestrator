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
