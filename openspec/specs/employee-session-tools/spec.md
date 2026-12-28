# employee-session-tools Specification

## Purpose
Give project employees accurate tool guidance for their assignments while isolating their work from other agents and workspaces.

## Requirements

### Requirement: Employee tools follow authenticated identity
The daemon SHALL use the run's workspace, session identity and matching project employee record to select employee tools for MCP and agent HTTP discovery and execution. It SHALL retain existing handler checks, first-turn restrictions and employee delivery prohibitions.

#### Scenario: An active employee takes an assignment
- **WHEN** an employee receives an ordinary scheduled turn
- **THEN** the engine-issued credentials list the same tools over MCP and agent HTTP, including employee duties, assets, operations, project, playbook, watch and file delivery
- **AND** the employee can inspect its own duties, assets and operations and cannot claim, create directly, advance or merge tickets

#### Scenario: A different agent requests employee tools
- **WHEN** a worker or non-employee session lists tools and attempts a direct employee call
- **THEN** no employee tool is listed or executable and the agent retains its usual non-employee tools

#### Scenario: Assignment boundaries
- **WHEN** an employee tries to verify another employee's assignment
- **THEN** the request fails and the assignment remains unchanged

### Requirement: Generated guidance matches authorized capabilities
Onboarding and turn instructions SHALL describe employee actions within current permission and list only workspace plugin tools registered for that session. Assignment text SHALL confer no permissions.

#### Scenario: Ticket permission varies
- **WHEN** the employee has observe permission
- **THEN** ticket proposals are absent from discovery and generated recommendations and direct proposals fail
- **WHEN** the employee has file or delegate permission
- **THEN** proposals are available subject to one-time human approval, with role selection allowed only for delegate

#### Scenario: Service discovery is available
- **WHEN** the workspace exposes services_list to the session
- **THEN** the brief identifies it for discovery and the employee can list and call it

#### Scenario: Service discovery is unavailable
- **WHEN** services_list is absent, restricted to another kind or registered only in another workspace
- **THEN** generated guidance explains that discovery is unavailable for this session without directing a call or disclosing restricted tools
- **AND** the session cannot call it and built-in duties remain available
