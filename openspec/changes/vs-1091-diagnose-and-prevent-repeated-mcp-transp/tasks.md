## 1. Establish the failure boundary

- [x] 1.1 Build the isolated HTTP reproduction across inbox, checkout, PR, ask, wake and KB calls. Record sanitized baseline results across warm, restart, simultaneous and staggered clients with fresh and reused connections.
- [x] 1.2 Compare the 10–16 s failures and ~31 s run age with separate client lifetime, call deadline and shared pause controls. Capture real response shapes and distinguish structured errors, HTTP failures, empty, truncated and malformed responses.
- [x] 1.3 Correlate route and adapter events through finish or premature close. Verify independent concurrent traces, timing, listener cleanup and exclusion of sensitive inputs.

## 2. Prevent recurrence and duplicate effects

- [ ] 2.1 Demonstrate the responsible path with a failing regression, correct the evidenced cause and repeat the timing matrix. Seek further evidence if only injected faults reproduce.
- [ ] 2.2 Enforce finite recovery for verified safe reads and test exhausted budgets, default-unsafe tools, conflicts and structured failures. Update worker instructions to reconcile uncertain mutations and stop when unresolved.
- [ ] 2.3 Interrupt before dispatch, during execution and after commit. Assert zero or single persisted effects, original identity where recoverable, unknown outcomes otherwise and no duplicate external attempts. Cover existing keyed races and pending deliveries.

## 3. Verify and document

- [x] 3.1 Document sanitized attribution, recovery limits and reconciliation in operations guidance. Record before/after evidence and unverified client behavior on the ticket.
- [x] 3.2 Run strict OpenSpec validation, focused regressions, lint and project checks. Serialize heavy stages with /tmp/weave-rip-build-serial.lock, check >22 GiB before each, preserve 20 GiB, limit additional writes to 2 GiB and use at most two test workers.
