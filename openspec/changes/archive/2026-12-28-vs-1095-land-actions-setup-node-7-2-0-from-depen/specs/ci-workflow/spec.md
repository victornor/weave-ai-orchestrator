## ADDED Requirements

### Requirement: CI and SDK publishing use the same pinned Node setup action

CI and SDK publishing SHALL select Node 26 and use actions/setup-node v7.2.0 pinned to its full release commit SHA.

#### Scenario: A workflow configures Node

- **WHEN** a CI job or SDK publishing job configures Node
- **THEN** its setup step selects Node 26 using the full commit SHA for actions/setup-node v7.2.0
