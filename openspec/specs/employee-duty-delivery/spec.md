# employee-duty-delivery Specification

## Purpose
Keep scheduled employee duties moving after an earlier assignment fails while preserving the normal limits on when work can start.

## Requirements

### Requirement: Subsequent duties survive terminal failure

The system SHALL offer the oldest pending assignment for an eligible idle employee in active or error state to normal run dispatch after the previous assignment fails. It SHALL preserve the failed result and serialize delivery across ticks and restarts.

#### Scenario: Another duty follows a failure
- **WHEN** an assignment ends in failure, leaving an idle employee in error with later duties pending and capacity available
- **THEN** the oldest pending duty starts once without manual intervention and subsequent duties start in order as the employee becomes available

#### Scenario: Restart before or after handoff
- **WHEN** the daemon restarts with a terminal failed assignment and the next assignment pending or already queued for dispatch
- **THEN** recovery and repeated ticks lead to one start for the next eligible assignment with no replay of the failed one

### Requirement: Recovery respects existing dispatch gates

Employee duty delivery SHALL preserve normal admission controls and SHALL exclude cancelled assignments.

#### Scenario: Capacity exhausted
- **WHEN** all applicable run slots are occupied
- **THEN** no additional run starts until capacity returns, at which point the eligible duty starts once

#### Scenario: Employee unavailable
- **WHEN** an employee is paused, inactive, bound to a ticket or already processing a wake
- **THEN** pending assignments wait until the employee is eligible

#### Scenario: Cancelled duty in backlog
- **WHEN** a pending assignment is cancelled before delivery and the daemon restarts
- **THEN** it remains cancelled and the next eligible assignment can start
