## ADDED Requirements

### Requirement: The weaver can acknowledge a worker's existing secret binding

Only the workspace weaver answering its own open worker-raised `question` directly through `weave_decision_answer` SHALL be able to request reuse via `reuseSecretKeys`, a nonempty list of distinct declared secret input keys. The daemon SHALL derive each name from the question. Reuse SHALL accept ordinary non-secret inputs alongside the list and reject any supplied secret values. Omission SHALL retain existing answer behavior.

The daemon SHALL verify the current ticket, asking worker and role in the decision workspace and project, the role's explicit grant of the exact registered name, stored presence and matching workspace, project or role scope at answer time. It SHALL refuse unavailable bindings without disclosing which check failed. A successful reference SHALL satisfy that field and produce only its declared name in the normal answer and wake. Reuse SHALL neither read nor write credential values, modify grants, nor bypass any answer or approval checks. Failure SHALL leave the decision, bindings and store unchanged and send no answer wake.

#### Scenario: Explicit reuse alongside other fields
- **WHEN** the weaver supplies the required ordinary fields and selects a required secret key whose binding is valid
- **THEN** the question closes once and the stored answer and worker wake map the selected key to the declared name without exposing a credential in any output or record

#### Scenario: No automatic satisfaction
- **WHEN** the weaver omits a required secret with no reuse selection despite a valid binding
- **THEN** the answer is refused and the question remains open

#### Scenario: Binding removed after the ask
- **WHEN** the role loses its grant, the registration disappears or the stored value is absent before submission
- **THEN** reuse fails without restoring access, even if an environment variable exists

#### Scenario: Scope mismatch
- **WHEN** a matching name belongs to another workspace, project or role or the asking worker no longer holds the ticket
- **THEN** the daemon refuses reuse without revealing registrations

#### Scenario: Invalid combination
- **WHEN** one key is unknown, repeated, non-secret or unavailable, a raw secret accompanies reuse, or another required field is missing
- **THEN** the entire submission fails without partial settlement

#### Scenario: No approval or relay shortcut
- **WHEN** reuse is requested on an approval, human-owned decision, relay, closed question or by an unauthorized actor
- **THEN** the request fails before any decision side effect
