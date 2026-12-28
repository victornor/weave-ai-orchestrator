## 1. Reproduce the stall

- [ ] 1.1 Use a fake runtime and scratch database to fail a scheduled employee turn and schedule two daily reports and six four-hour checks. Record the pre-fix failing regression and identify the blocking gate from persisted run, agent, wake and queue states.

## 2. Restore delivery

- [ ] 2.1 Share idle eligibility between employee handoff and run dispatch. Verify the regression now records one start per later assignment in order across repeated ticks, leaving the failed result intact.
- [ ] 2.2 Cover boot recovery with the next duty pending and already dispatched in separate tests. Assert one start per eligible assignment and none for cancelled work.
- [ ] 2.3 Exercise full capacity and release, pause, inactive employee, ticket binding and outstanding wakes. Assert no premature or duplicate starts and progress when eligible.

## 3. Verify integration

- [ ] 3.1 Run lint and the core/server and UI suites sequentially with capped parallelism. Record both result blocks and the synthetic causal trace on the ticket, distinguishing any unverified incident details.
