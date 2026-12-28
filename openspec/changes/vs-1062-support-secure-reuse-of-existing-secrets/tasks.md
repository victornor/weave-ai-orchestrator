## 1. Authorize and settle references in core

- [ ] 1.1 Add a value-free binding check for current worker, ticket, project, role, workspace registration, scope and encrypted presence. Test each valid scope, revoked grants, missing registration or entry, stale assignment, host-only values and cross-scope matches using isolated fixtures.
- [ ] 1.2 Extend the internal answer request and validate explicit reuse keys, actor, owner, kind and ordinary inputs before side effects. Record declared names and wake once without secret reads, writes or role changes. Test omission, invalid combinations, multi-field failure, unauthorized actors, relays, approvals and replay.

## 2. Expose and verify the weaver tool

- [ ] 2.1 Add reuseSecretKeys to weave_decision_answer schema, forwarding and guidance using VS-1015 input keys. Reject misuse before relay dispatch. Exercise the tool with a worker question and verify the resulting answer and wake.
- [ ] 2.2 Verify synthetic credential redaction across responses, errors, persisted decisions, activity, events, wake payloads and available log captures. Assert unchanged bindings and store on success and failure, plus unchanged legacy secret entry and approval behavior.
- [ ] 2.3 Run focused tests, repository lint and the core/server and UI suites sequentially with at most four workers. Record each suite block separately.
