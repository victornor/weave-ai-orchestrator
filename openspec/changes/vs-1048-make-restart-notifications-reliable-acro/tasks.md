## 1. Bind the relay to the announcement

- [x] 1.1 Return the primary line receipt to restart announcement and carry its IDs on the system wake. Test one immediate line and wake per workspace and boot, preserving first-boot and upgrade exclusions.
- [x] 1.2 Implement read-only lookup and atomic keyed summary insertion in the thread service. Verify concurrent submissions, key collisions, first body preservation and single outbound side effects.

## 2. Recover interrupted summaries

- [x] 2.1 Expose Weaver-only check and submit operations scoped to a verified run wake and original notice. Test missing evidence, mixed wakes, authorization, destination stability and channel status.
- [ ] 2.2 Update the Weaver template, skill and operations guidance with bounded recovery, explicit uncertainty and manual inspection steps. Test rendered instructions including the exception to ordinary write retries.

## 3. Verify with mocks

- [x] 3.1 Exercise unavailable MCP before submission and lost acknowledgement after commit through mocked calls. Assert one line and one summary in primary history, stable IDs and no extra channel sends across two workspaces and a later boot.
- [ ] 3.2 Cover inconclusive checks and pending or failed external delivery without replay. Run focused tests, lint, type checks, strict OpenSpec validation and sequential capped project suites. Record each suite block separately.
