## 1. Trace observed outcomes

- [x] 1.1 Review available sanitized incident evidence and capture isolated SDK responses for invalid reads, invalid sends, failed encoding and protocol rejection. Record observed distinctions and remaining unknowns on VS-1044.
- [x] 1.2 Add HTTP regression tests checking matching text and structured error values, isError, retryability and zero deliveries on validation failures.

## 2. Protect the MCP boundary

- [x] 2.1 Contain result encoding exceptions and verify a fake post-dispatch serialization failure produces a safe non-retryable envelope with one invocation and unchanged success behavior.
- [x] 2.2 Add request-scoped stage diagnostics and test handled, encoding, SDK rejection, transport throw and abort paths with sensitive sentinel values excluded from logs.
- [x] 2.3 Simulate lost responses after fake send dispatch and verify exactly one outbound effect, no automatic retry and no inferred delivery status.

## 3. Verify and report

- [x] 3.1 Document how to interpret diagnostics and check for existing delivery, then report evidence and limits for both incidents on the ticket.
- [x] 3.2 Run lint and capped sequential full suites, recording both suite blocks and any limitations.
