# human-decisions/worker-question-relay Specification

## Purpose
Give the owning weaver enough information to relay a worker's decision and record the selected values using their exact keys.

## Requirements

### Requirement: The owning weaver can read a worker decision form

The agent tools SHALL expose the decision title and full context, its current status, options and their keys, recommendation, free-text policy, and ordered input definitions with keys, labels, types, required flags and applicable choice keys, labels, recommendations and free-form policy. The same view SHALL be available both in the decision wake returned by `weave_inbox` and by a later lookup using the decision ID.

#### Scenario: The decision wakes the owning weaver

- **WHEN** a worker raises a decision with two options and several structured inputs
- **THEN** the owning weaver's inbox supplies the question and all the keys and requirements needed to relay it

#### Scenario: A reply arrives on a later turn

- **WHEN** the owning weaver looks up the decision by ID on a turn without its original wake
- **THEN** the lookup returns the same form with its current status and the weaver can use the existing answer tool to record the selected keys and values

### Requirement: Decision form access is owner scoped and read only

Both paths SHALL require the owning workspace's weaver and a weaver-owned worker ask of an askable kind. They SHALL expose only decision form metadata. Secret values, recorded answer inputs, approval targets and other internal decision data SHALL be excluded. Existing answer ownership, validation and approval gates SHALL apply.

#### Scenario: The caller lacks ownership or the card is a system approval

- **WHEN** a worker or a different workspace requests the decision, or the weaver requests a human-owned or system approval card
- **THEN** the request returns no decision form and confers no authority to answer the card

#### Scenario: The form includes a secret input

- **WHEN** the owning weaver reads a decision with a secret input
- **THEN** the form exposes its key, label, type and required flag without a credential value or secret registration name
