## ADDED Requirements

### Requirement: Transition blocker references resolve within the workspace

A ticket transition SHALL accept internal ticket IDs and human-readable ticket identifiers in its blocker list, including mixed lists. It SHALL resolve references within the target ticket's workspace and use the canonical IDs for cycle validation and dependency storage.

#### Scenario: Mixed valid blocker references

- **WHEN** a caller transitions a ticket with an internal ID and an identifier that resolve to distinct tickets in its workspace
- **THEN** the transition succeeds if its other guards pass and persists both dependencies by internal ID

#### Scenario: Mixed valid and invalid blocker references

- **WHEN** a transition's blocker list includes a valid reference and a reference that is unknown or belongs to another workspace
- **THEN** the transition rejects the request with an actionable error naming the invalid reference and preserves the ticket status and existing dependencies

#### Scenario: A blocker identifier introduces a cycle

- **WHEN** resolving a blocker identifier would create a dependency cycle
- **THEN** the transition rejects the request and preserves the ticket status and existing dependencies
