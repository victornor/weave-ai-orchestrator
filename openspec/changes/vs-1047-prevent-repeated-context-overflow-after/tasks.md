## 1. Context evidence and finalization

- [x] 1.1 Trace OpenCode structured errors and last-step cache accounting through serve and fallback. Add evidence-backed fixtures for rejection, missing usage, stale errors and ordinary timeout.
- [x] 1.2 Propagate definitive context exhaustion and available counts through finalization without changing genuine timeout, cancellation, success or billed usage.

## 2. Bounded worker recovery

- [x] 2.1 Retire the exhausted session and persist one linked, size-limited fresh handoff preserving worktree, ticket progress and outstanding input references.
- [x] 2.2 Enforce the attempt limit through dispatch, restart and relaunch. Park with actionable diagnostics on unsafe handoff or repeated rejection and clear recovery state on success.
- [x] 2.3 Exercise a simulated context limit before and after restart, including interrupted recovery, duplicate wakes, successful resume, repeated overflow and preservation of dirty files and inputs.

## 3. Failure reporting and verification

- [x] 3.1 Align worker lookup and failure events by execution order and guard elapsed time. Test reversed timestamps, latest failure detail and ordinary timeout reporting.
- [ ] 3.2 Run focused adapter, recovery and worker route tests, lint, sequential capped core/server and UI suites and strict OpenSpec validation.
