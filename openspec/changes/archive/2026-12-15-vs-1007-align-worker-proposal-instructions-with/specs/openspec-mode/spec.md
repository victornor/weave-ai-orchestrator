## MODIFIED Requirements

### Requirement: Shipped worker and weaver guidance reads the project's mode

The shipped worker skills and the shipped weaver skill SHALL state that OpenSpec is a per-project mode an agent can read. The rendered worker brief and worker `AGENTS.md` SHALL direct a bound change ticket through OpenSpec propose and apply, and an unbound change ticket through the short-plan fast path. Worker planning guidance SHALL direct a fresh change ticket through `todo → proposing → proposed` in either mode and direct workers already in `proposing` to complete or revise their plan before requesting `proposed`. Implementation SHALL follow plan approval.

#### Scenario: The worker skill describes both modes

- **WHEN** the shipped worker skill is read as source
- **THEN** it states that OpenSpec is a project property and describes the short-plan fast path for an unbound change ticket

#### Scenario: The weaver skill notes the mode

- **WHEN** the shipped weaver skill is read as source
- **THEN** it states that OpenSpec is a per-project property the weaver can read

#### Scenario: A fresh change ticket enters proposing before submission

- **WHEN** the daemon renders worker guidance for a change ticket in `todo` in either planning mode
- **THEN** the guidance directs the worker to transition to `proposing`, prepare the mode-specific plan, and request `proposed` when the required plan artifacts are ready

#### Scenario: A fast-path worker is not told to propose

- **WHEN** the daemon renders worker guidance for an unbound change ticket
- **THEN** the guidance directs the worker to record the short plan in `approach` without invoking OpenSpec propose or apply

#### Scenario: A worker resumes planning

- **WHEN** a worker starts a turn with a change ticket already in `proposing`
- **THEN** the guidance directs the worker to complete or revise the mode-specific plan in its current state and request `proposed` when ready
