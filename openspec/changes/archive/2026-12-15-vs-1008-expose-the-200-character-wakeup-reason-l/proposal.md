## Why

Workers can submit wakeup reasons that exceed the existing 200-character limit because the parameter description omits the allowed length. Showing the limit before a worker calls the tool avoids a predictable validation failure.

## What Changes

- State the inclusive 1–200 character range in the worker-facing `weave_schedule_wakeup` reason description.
- Verify the rendered description and exercise the existing 200- and 201-character boundaries.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `agent-tools/self-scheduled-wake` will specify how the tool advertises its reason length.

## Impact

The server tool metadata and scheduled-wakeup tests are affected. Validation and scheduling behavior stay as implemented.
