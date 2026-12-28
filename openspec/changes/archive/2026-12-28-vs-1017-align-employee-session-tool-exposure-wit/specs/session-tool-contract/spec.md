## ADDED Requirements

### Requirement: Session fingerprints reflect employee access
For persistent role sessions the daemon SHALL fingerprint the definitions exposed to the specific agent within its workspace and re-evaluate them before resume.

#### Scenario: A permission change removes a tool
- **WHEN** a file-capable employee changes to observe before its next turn
- **THEN** the session holding the proposal tool is retired before resume and fresh discovery excludes it

#### Scenario: Different access within a kind
- **WHEN** an ordinary session and an employee alternate turns with unchanged tool definitions
- **THEN** each can resume its own session without inheriting the other's definitions or triggering a reset because of the other agent
