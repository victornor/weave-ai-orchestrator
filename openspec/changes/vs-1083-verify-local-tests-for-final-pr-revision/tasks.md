## 1. Hold and preparation

- [ ] 1.1 Add default-off owner configuration, durable scoped holds, request and merge intent storage with restart tests.
- [ ] 1.2 Gate ready, push, cleanup and merge on verified no-run coverage. Suppress automatic retries, alternate paths and recovery triggers for held PRs. Test missing controls and unchanged defaults.
- [ ] 1.3 Split explicit preparation from resume, retaining grant and lease checks. Verify remote archive and integrated tree, persist request and release lock. Test unchanged heads and ambiguous writes.

## 2. Local verification

- [ ] 2.1 Implement authenticated local controller dispatch and proof retrieval with a fake isolated verifier fixture. Test both targets, complete suites, tampering, replay, expiry, failure and inaccessible evidence.
- [ ] 2.2 Verify complete structured check and protection evidence and narrow optional exceptions. Test expected absence, infrastructure proof, mixed failures, unknowns and required checks.

## 3. Guarded landing

- [ ] 3.1 Implement explicit serialized resume, enforced exclusive base guard and fresh approval, policy, evidence, tree and ref checks before synchronous head-matched merge. Test races, drift and unavailable guards.
- [ ] 3.2 Verify merged commit, parentage and tree before completion including crash recovery. Test mismatch, reconciliation and concurrent requests without duplicate writes.

## 4. Operations and validation

- [ ] 4.1 Document v1 contract, isolation, operator prerequisites, independent bootstrap, hold recovery and rollback without live changes.
- [ ] 4.2 Run strict OpenSpec validation, lint and local core and UI suites sequentially with capped workers and disk checks. Record separate outputs and any unverified external dependencies.
