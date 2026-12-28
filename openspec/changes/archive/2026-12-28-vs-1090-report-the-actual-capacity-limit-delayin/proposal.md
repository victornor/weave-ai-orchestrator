## Why

Worker-assignment warnings describe a project admission refusal as a wait for a role slot. Repeat warnings also reset the elapsed timer, hiding how long the capacity block has lasted.

## What Changes

- Report the project and live-worker usage that the spawn gate observed when it refused admission.
- Keep the elapsed capacity wait across reminders while retaining the existing reminder cadence.
- Cover project saturation, a full stored role setting with room in the project, and mixed-role usage across projects.

## Capabilities

### Modified Capabilities

- `worker-concurrency/project-cap` covers capacity evidence and assignment-wait reporting.

## Impact

Worker spawn errors and supervisor logs and conductor wakes carry admission evidence. The existing project cap continues to govern spawn admission.
