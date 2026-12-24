## ADDED Requirements

### Requirement: Bounded handoff after OpenCode worker context exhaustion
The daemon SHALL prevent reuse of an exhausted OpenCode worker session and allow at most one automatic fresh-session handoff per unresolved overflow episode. It SHALL preserve the worker, ticket, model, worktree, prior run history and outstanding inputs across restart.

#### Scenario: Recovery pending at restart
- **WHEN** an overflow is recorded and the daemon restarts before the recovery wake runs
- **THEN** one replacement turn receives bounded progress and input references without the failed session or full transcript
- **AND** a successful turn ends the episode and normal session resume works again

#### Scenario: Recovery cannot proceed
- **WHEN** a safe handoff cannot be constructed or the replacement also exceeds the limit
- **THEN** the worker stops with a visible blocker identifying the latest failure and how to reduce the input before retrying
- **AND** no automatic retry or restart replays either exhausted session

### Requirement: Worker failure reporting follows execution order
Worker lookup and failure notifications SHALL identify the same latest failed attempt when it is the worker's most recent run. Reported durations SHALL never be negative.

#### Scenario: Clock moves backwards
- **WHEN** a later worker turn fails with wall timestamps earlier than its predecessor and finishes before its recorded start
- **THEN** lookup returns the later turn's run ID and failure matching its event
- **AND** elapsed time is nonnegative or unavailable
