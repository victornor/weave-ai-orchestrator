## ADDED Requirements

### Requirement: Restart summaries recover by inspecting stored state

For each same-release restart the system SHALL keep the immediate daemon line and the separate Weaver summary in the same workspace primary thread selected for the notice. The Weaver SHALL have a read-only check and an idempotent submission for that restart. Repeated or concurrent submissions SHALL preserve the first stored summary and cause no additional outbound event or channel work. Recovery SHALL leave the immediate line and wake untouched.

#### Scenario: Transport unavailable before submission
- **WHEN** MCP cannot reach the server for a restart summary and later recovers
- **THEN** the Weaver can check that the summary is absent and submit it once, leaving exactly one daemon line and one summary in that primary thread

#### Scenario: Acknowledgement lost after storage
- **WHEN** the server stores the summary and the caller loses the response
- **THEN** a check returns the original message ID and current channel status without sending anything, and a racing submission cannot create another copy

#### Scenario: Independent restarts and workspaces
- **WHEN** two workspaces observe the same boot and later another restart occurs
- **THEN** each workspace can store one line and one summary for each boot, even with identical summary text or unrelated human wakes

#### Scenario: Invalid request
- **WHEN** a caller lacks a matching authorized restart wake or the original notice cannot be verified
- **THEN** the system rejects the request without writing to any thread or exposing an unrelated message

### Requirement: Restart recovery distinguishes storage from external acknowledgement

The tool and Weaver instructions SHALL distinguish absence, confirmed thread storage with current delivery status, and an unavailable or inconclusive check. They SHALL NOT infer external delivery from storage or transport failure. The always-loaded instructions and skill SHALL direct the Weaver to check after interruption, submit only on confirmed absence, and record an actionable unconfirmed outcome when inspection fails. They SHALL forbid blind resends and fallback to ordinary human sends for this relay.

#### Scenario: Stored but pending or failed externally
- **WHEN** the summary exists with pending or failed channel delivery
- **THEN** the Weaver reports storage and the channel state separately and directs inspection of that message without another submission

#### Scenario: Confirmation remains unavailable
- **WHEN** the Weaver cannot establish storage after bounded read-only checks
- **THEN** it records the workspace, boot, uncertainty and how to inspect the primary thread after recovery without another write to chat
