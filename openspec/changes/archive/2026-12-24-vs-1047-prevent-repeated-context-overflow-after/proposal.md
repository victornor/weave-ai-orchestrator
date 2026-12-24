## Why

An OpenCode worker exceeded its context window twice, requesting even more tokens after recovery. Conflicting run lookups and a timeout with negative elapsed time hid the cause and left the operator without a path forward.

## What Changes

- Recognize definitive context rejection even when the process later times out. Keep genuine timeouts intact.
- Allow one bounded recovery on the same worker and model. Keep the worktree and durable inputs, prevent oversized replay across restart, and explain how to unblock a failed recovery.
- Align worker lookup and failure notifications on the newest attempt and report nonnegative elapsed time.

## Capabilities

### New Capabilities

### Modified Capabilities

- `opencode-runtime` — distinguish context exhaustion in turn results and account for the last request.
- `run-recovery` — bound worker recovery and report the correct failed attempt.

## Impact

OpenCode adapter, core run finalization, session and wake handling, worker diagnostics and tests. No live retry, model change or cross-workspace operation.
