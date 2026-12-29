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

For a worker-owned askable decision, both paths SHALL require the owning workspace's weaver and a
weaver-owned worker ask of an askable kind. They SHALL expose only decision form metadata. Secret
values, recorded answer inputs, approval targets and other internal decision data SHALL be excluded
from the form. Existing answer ownership, validation and approval gates SHALL apply.

For a decision that is not a worker-owned weaver ask (including human-owned approvals), the lookup
SHALL return either the separate recorded-state view defined by "The weaver can read a human-owned
decision's recorded review and answer state" or `not_found` when the id is unknown or belongs to
another workspace; it SHALL return no worker decision form and confer no authority to answer the card.

#### Scenario: The caller lacks ownership or the card is a system approval

- **WHEN** a worker or a different workspace requests the decision, or the weaver requests a human-owned or system approval card
- **THEN** a worker or foreign-workspace caller receives no decision form, a human-owned or system approval returns no worker form and no answer authority, and a foreign-workspace id is `not_found`

#### Scenario: The form includes a secret input

- **WHEN** the owning weaver reads a worker decision with a secret input
- **THEN** the form exposes its key, label, type and required flag without a credential value or secret registration name

### Requirement: The weaver can read a human-owned decision's recorded review and answer state

The workspace weaver SHALL be able to look up a human-owned decision in its workspace by id through
`weave_decision_get` and receive a read-only state view containing its identity and status, options,
free-text policy, recommendation, sanitized input definitions, recorded review state (status, timestamp,
note, waiting-on text, reviewing agent and reviewed head), recorded answer state (answer key, text,
inputs, answering actor and timestamp, response history and relay source) and any stored merge binding
(url, branch, base, head and method). The view SHALL NOT expose secret values, secret registration
names, input defaults or the ability to answer the decision. An unknown id or an id in another
workspace SHALL return `not_found`.

#### Scenario: Verify a human-owned merge card's recorded state

- **WHEN** the weaver reads a human-owned `merge_approval` after marking it looked at
- **THEN** the response reports its status, review status and note, reviewed head, stored merge binding head and whether an answer has been recorded, with no authority to answer it

#### Scenario: Human-owned answer state is visible

- **WHEN** a human has answered a human-owned decision and the weaver reads it by id
- **THEN** the state view reports the answer key or text, answering actor and timestamp, and recorded response history

#### Scenario: Secret material is not exposed

- **WHEN** the decision has secret inputs or stored secret bindings
- **THEN** the state view exposes no secret value and no secret registration name

#### Scenario: Foreign workspace id is not readable

- **WHEN** the weaver requests a decision id belonging to another workspace
- **THEN** the lookup returns `not_found` and no decision state
