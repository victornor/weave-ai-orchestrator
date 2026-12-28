## ADDED Requirements

### Requirement: Assignment delay warnings report the admission limit

When worker spawn is refused for capacity, the refusal SHALL carry the identity and live-worker usage and limit of the project checked by the spawn gate. Supervisor warnings and conductor wakes about the wait SHALL attribute it to that project and report those counts from the latest refusal. The warning SHALL report elapsed time since the first consecutive capacity refusal for the pending assignment, including across repeated warnings.

#### Scenario: Another project is full

- **WHEN** a pending assignment is refused because its project's pool is full and a different project still has room
- **THEN** the warning and wake identify the refused assignment's project and its observed usage and limit

#### Scenario: Stored role maximum is reached while its project has room

- **WHEN** a role reaches its stored maximum and the spawn gate admits an assignment for that role
- **THEN** the supervisor emits no capacity-wait warning for that assignment

#### Scenario: Workers of multiple roles fill one project

- **WHEN** workers of multiple roles fill the project and a ticket's assigned role has zero live workers
- **THEN** the warning and wake use the project total and limit

#### Scenario: Repeated warnings report the full wait

- **WHEN** consecutive refusals continue across multiple warning intervals
- **THEN** later warnings report the elapsed time since the first refusal with the latest usage and limit
