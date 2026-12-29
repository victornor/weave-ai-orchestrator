## MODIFIED Requirements

### Requirement: Transition blocker references resolve within the workspace

A ticket write — creation, transition, or blocker replacement — SHALL accept internal ticket IDs and human-readable ticket identifiers in its blocker list, including mixed and differently-cased lists. It SHALL resolve each reference to its canonical internal ticket ID before using it for open-blocker checks, cycle validation, or dependency storage. References MUST resolve to tickets in the target ticket's workspace and to the same project as the target ticket when both carry a project.

#### Scenario: Mixed valid blocker references

- **WHEN** a caller writes a ticket or transition with an internal ID and an identifier that resolve to distinct tickets in the target ticket's workspace and project
- **THEN** the operation succeeds if its other checks pass and persists both dependencies by canonical internal ID

#### Scenario: Create with a blocker identifier

- **WHEN** a caller creates a ticket with `blockedBy` naming an existing ticket by its human-readable identifier
- **THEN** the ticket is created with its open blockers reflected in its status and the dependency row stores the blocker's internal ID

#### Scenario: Blocker replacement with identifiers

- **WHEN** a caller replaces a ticket's blockers with identifiers or mixed identifiers and internal IDs
- **THEN** the stored dependencies use canonical internal IDs and the ticket's blocked status reflects the resolved blockers

#### Scenario: Mixed valid and invalid blocker references

- **WHEN** a blocker list includes a valid reference and a reference that is unknown or belongs to another workspace
- **THEN** the operation rejects the request with an actionable `not_found` error naming the invalid reference and preserves the ticket's prior status, dependencies, or non-creation

#### Scenario: Blocker from another project

- **WHEN** a blocker reference resolves to a ticket in a different project than the ticket being written
- **THEN** the operation rejects the request with a clear `validation` error naming the reference and preserves the ticket's prior status, dependencies, or non-creation

#### Scenario: A blocker identifier introduces a cycle

- **WHEN** resolving a blocker identifier would create a dependency cycle
- **THEN** the operation rejects the request and preserves the ticket's prior status, dependencies, or non-creation
