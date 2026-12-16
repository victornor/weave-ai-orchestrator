## 1. Reproduce and trace

- [x] 1.1 Trace turn failure, supervisor and manual probes, successful completion and wake dispatch. Record the evidence and limits of incident attribution on VS-1009.
- [x] 1.2 Use isolated fake Claude credentials and simulated results to test late turn success, a newer failure during a check and unknown expiry evidence. Record which cases wrongly release queued work before edits. If only external failure is supported, report it and stop before production changes.

## 2. Correct demonstrated release paths

- [ ] 2.1 Guard demonstrated stale completions and checks against newer failures. Verify deterministic overlap tests retain the pause, incident, decision and wakes without a recovery notice.
- [ ] 2.2 Correct demonstrated Claude expiry comparison gaps. Verify unchanged or missing evidence holds the gate, genuine renewal releases once, and manual checks and other runtimes retain their contracts.
- [ ] 2.3 Test independent workspace credentials and immediate repeat auth failure after release. Assert scoped wake dispatch, renewed reporting and pauses, periodic lockout and subsequent genuine recovery.

## 3. Verify

- [ ] 3.1 Run focused tests, lint, capped sequential full suites and strict OpenSpec validation. Document results and any remaining uncertainty on the ticket.
