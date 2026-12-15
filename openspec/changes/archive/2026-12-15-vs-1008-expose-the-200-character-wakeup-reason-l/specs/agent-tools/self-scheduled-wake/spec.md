## ADDED Requirements

### Requirement: The self-scheduled wake tool advertises its reason length

The worker-facing `weave_schedule_wakeup` schema SHALL describe the `reason` field as accepting 1–200 characters inclusive. The tool SHALL accept a 200-character reason and reject a 201-character reason when the other arguments are valid.

#### Scenario: A worker reads the reason description

- **WHEN** a worker reads the rendered tool schema
- **THEN** the `reason` description states the 1–200 character range

#### Scenario: A reason reaches the maximum length

- **WHEN** a worker supplies a 200-character reason with valid timing
- **THEN** the tool queues a wakeup with that reason

#### Scenario: A reason exceeds the maximum length

- **WHEN** a worker supplies a 201-character reason with valid timing
- **THEN** the tool returns a validation error and queues no wakeup
