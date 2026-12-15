## Why

Workers following the fresh-ticket instructions can request `todo → proposed`, which the change-ticket lifecycle rejects. Workers need the same valid entry sequence for both planning modes.

## What Changes

- Tell workers to transition from `todo` to `proposing`, prepare the plan, and request `proposed` in the same turn when ready.
- Explain how to complete or revise the plan when a turn starts in `proposing`.
- Check rendered instructions against the shared transition rules.

## Capabilities

### New Capabilities

### Modified Capabilities

- `openspec-mode` — Worker guidance follows the change-ticket planning transitions in both modes.

## Impact

Worker prompts, shipped skills, transition tool guidance, and prompt regression tests.
