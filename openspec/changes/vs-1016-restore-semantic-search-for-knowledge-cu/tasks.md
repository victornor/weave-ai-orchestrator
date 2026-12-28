## 1. Reproduce packaged model resolution

- [x] 1.1 Compare the VS-892 and current packaged Node dependency and cache paths. Capture a sanitized failing trace with scratch config and identify the first failing step.
- [x] 1.2 Turn the captured conditions into an isolated regression that fails on the original loader and verifies the resolved model resource.

## 2. Restore loading and diagnostics

- [x] 2.1 Correct the demonstrated resolution defect and replay the regression to verify cold load and offline cache reuse across working directories.
- [x] 2.2 Surface safe stage-specific recovery guidance through the semantic error, keyword reason and operator logs. Test cache and download failures, redaction, cooldown and successful retry.

## 3. Verify caller behavior

- [x] 3.1 Exercise project curation and weaver tool calls with synthetic notes. Assert ranked paraphrase hits, project isolation, keyword fallback hits and status before and after recovery.
- [ ] 3.2 Run a packaged real-model smoke check with sqlite-vec from an empty cache and a fresh offline process. Record results for both callers, run lint and the capped suites sequentially, and document any verification gaps.
