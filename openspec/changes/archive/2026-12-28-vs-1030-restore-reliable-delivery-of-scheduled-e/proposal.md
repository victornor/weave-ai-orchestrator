## Why

After the December 20 failure, two daily reports and six four-hour checks remained pending for about a day. The employee queue only hands work to active agents even though the run dispatcher also accepts idle agents in error. A terminal failure can therefore strand later duties across ticks and restarts.

## What Changes

- Reproduce the failure with synthetic scheduled assignments and verify the persisted state that blocks handoff.
- Align employee assignment eligibility with the run dispatcher while retaining existing pause, cancellation, serialization and capacity rules.
- Test actual run starts through recovery, including repeated ticks and restart.

## Capabilities

### New Capabilities
- `employee-duty-delivery` covers delivery of subsequent scheduled assignments after failure.

### Modified Capabilities

None.

## Impact

Core employee dispatch, the run dispatcher's idle status definition, and focused core/server tests. Existing storage, scheduling cadence and public APIs remain unchanged. No live queue operations, replay or external communication.
