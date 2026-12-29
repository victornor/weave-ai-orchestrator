## 1. Fix the routine filing cap

- [ ] 1.1 In `applyRoutineFilingPolicy`, always stamp `originKind: 'routine'` and a `routine:<rid>:...` fingerprint on `file_work` filings so caller-supplied origins cannot evade the cap.
- [ ] 1.2 Count only tickets created by the current run (`created_run_id = actor.runId`) under the routine's prefix, removing the cross-fire open-ticket branch.
- [ ] 1.3 Include configured limit, filed count and remaining count in the rejection message and error details.

## 2. Cover the cap boundaries and regressions

- [ ] 2.1 Add tests for configured caps 1, 4, 5 and 8, verifying cap success then rejection with accurate filed/limit/remaining reporting.
- [ ] 2.2 Add tests for omitted `maxTicketsPerFire` (default 3) and for open tickets from an earlier fire not consuming the new fire's cap (the fifth-of-eight regression).
- [ ] 2.3 Add a test that a caller-supplied `originKind`/`originFingerprint` is normalized and still counted.
- [ ] 2.4 Run `pnpm test` and confirm the core/server and UI suite blocks pass.
