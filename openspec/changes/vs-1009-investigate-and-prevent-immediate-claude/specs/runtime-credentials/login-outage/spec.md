## MODIFIED Requirements

### Requirement: A probe alone does not lift the gate

The system SHALL NOT release a gated runtime because a probe described the account. It SHALL release only when a turn on that runtime succeeds, or the runtime's credential has changed since the failure and a probe then describes the account, or the operator triggers the re-check. If a runtime is gated again within 15 minutes of a probe-based release, the periodic probe SHALL stop releasing it until a turn succeeds or the operator re-checks.

For Claude, recovery evidence SHALL belong to the same workspace and runtime and SHALL come from a turn or check begun after the latest authentication failure. A periodic check SHALL require a readable changed credential expiry and a successful account description. An operator re-check may bypass the expiry comparison but SHALL still require a successful description. A stale result SHALL leave the current gate, outstanding incident, decision and queued work intact and SHALL NOT announce recovery.

#### Scenario: Probe works but the login is still expired
- **WHEN** the probe describes the account but the credential is unchanged since the failure
- **THEN** the runtime stays gated and its card stays open

#### Scenario: Release followed by another failure
- **WHEN** a probe releases the runtime and an authentication failure re-gates it within 15 minutes
- **THEN** the periodic probe no longer releases it until a turn succeeds or the operator re-checks
#### Scenario: An older turn finishes late
- **WHEN** a Claude turn already running when another turn fails authentication finishes successfully
- **THEN** the login pause remains and no recovery is reported

#### Scenario: A newer failure overtakes a re-check
- **WHEN** another Claude authentication failure occurs while a periodic or operator check is pending
- **THEN** a positive result from that check cannot clear the newer failure

#### Scenario: Expiry evidence is missing
- **WHEN** the current Claude expiry is unreadable or there is no recorded failure baseline
- **THEN** account information alone cannot automatically resume work

#### Scenario: Independent credentials
- **WHEN** two workspaces are gated and only one has a changed Claude expiry and a successful re-check
- **THEN** only that workspace resumes its queued work and announces recovery once
