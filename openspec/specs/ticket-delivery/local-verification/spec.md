# ticket-delivery/local-verification Specification

## Purpose
Permit an operator to require authenticated local tests of a prepared pull request while preventing paid recovery runs and retaining merge controls.

## Requirements

### Requirement: Durable scoped hold
Local verification SHALL default off. Owner selection by project, repository and PR SHALL inhibit automatic landing retries and recovery pushes before preparation and across restart. The daemon SHALL verify current trusted no-run controls covering every affected event before any ready transition, preparation push or merge. Missing or expired controls SHALL retain the hold.

#### Scenario: Unconfirmed controls
- **WHEN** a selected draft reaches review without verified controls
- **THEN** the daemon neither readies nor pushes it

#### Scenario: Restart during wait
- **WHEN** supervision resumes with empty checks on a held PR
- **THEN** no automatic retry, recovery commit or push occurs

#### Scenario: Ordinary PR
- **WHEN** an unselected PR qualifies for existing check recovery
- **THEN** existing recovery remains available

### Requirement: Authenticated verification of both targets
After authorized preparation the daemon SHALL persist a fresh request binding project, repository, PR, ticket, grant, refs, final remote SHA and tree, base SHA, merge method, integrated tree, suites, policy, environment and expiry. It SHALL release the lock while the trusted verifier runs pinned suites in disposable isolation without credentials or evidence authority. Only authentic, unexpired, complete passing results with log digests bound to that request SHALL qualify.

#### Scenario: Coincident trees
- **WHEN** both target trees match and only head results exist
- **THEN** resume is refused

#### Scenario: Invalid proof
- **WHEN** a worker supplies success or a signed result is altered, expired, failed or belongs to a prior request
- **THEN** the PR stays unmerged

### Requirement: Limited hosted exceptions
The daemon SHALL require complete current check evidence. Only explicitly authorized expected absence or independently proven infrastructure-only gaps on named optional checks MAY be covered. Required contexts, reviews and forge enforcement SHALL remain intact without publishing success.

#### Scenario: Mixed results
- **WHEN** a proven infrastructure failure accompanies a real failure, pending result or unknown context outcome
- **THEN** landing is refused

#### Scenario: Expected absence
- **WHEN** only a named optional check is verifiably absent as authorized and all other gates pass
- **THEN** guarded merge is permitted

### Requirement: Explicit serialized resume
Explicit resume SHALL revalidate approval, policy, evidence, refs and computed trees under project serialization and an enforceable base guard through head-matched merge. Resume SHALL never reprepare. Drift or uncertainty SHALL block. Completion SHALL require forge confirmation and verified merged commit, base parent and tree even after restart.

#### Scenario: Concurrent landing
- **WHEN** another landing advances the base while tests run
- **THEN** resume rejects stale evidence without pushing

#### Scenario: Missing guard
- **WHEN** only a head match and daemon mutex are available
- **THEN** merge is refused

#### Scenario: Unexpected merge tree
- **WHEN** reconciliation observes a merge with a different tree
- **THEN** the ticket remains incomplete and the mismatch is reported
