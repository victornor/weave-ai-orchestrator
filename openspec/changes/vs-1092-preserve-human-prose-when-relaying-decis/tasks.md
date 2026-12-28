## 1. Core relay validation and storage

- [x] 1.1 Add response persistence and decision readback with migration coverage for existing decisions, multiple responses, retries and later resolution.
- [x] 1.2 Enforce actor, owner, kind, secret and source checks in core. Test linked replies, stored body fidelity, mismatched text, unrelated messages, unsupported keys and protected paths with no writes.
- [x] 1.3 Separate pending responses from completed prose answers. Test synthetic VS-1054 and VS-1076 cases, incomplete agreement, explicit dismissal, later completion and event, wake and memory effects.

## 2. Tool contract and verification

- [x] 2.1 Align MCP validation, results, descriptions and weaver skill. Exercise message-only relay across all three kinds, pending results, invalid input maps and unchanged direct answer behavior in MCP tests.
- [ ] 2.2 Run focused tests, lint, type checks, strict OpenSpec validation and sequential full suites. Serialize heavy stages with /tmp/weave-rip-build-serial.lock, check above 22 GiB before each, preserve 20 GiB, limit additional writes to 2 GiB and tests to two workers.
