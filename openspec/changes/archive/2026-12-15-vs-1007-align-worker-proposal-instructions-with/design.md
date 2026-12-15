## Context

The shared change transition table allows `todo → proposing` and `proposing → proposed`. The latter transition runs the mode-specific plan checks and publishes the plan for approval.

## Goals / Non-Goals

- Give fresh and resumed workers actionable planning instructions in both modes.
- Preserve the existing transition table, plan validation, visual plan requirement, and approval handling.

## Decisions

- Put the entry transition before artifact preparation in fresh-ticket guidance. Workers starting in `proposing` can finish incomplete planning as well as respond to a validation error or revision request.
- Align the shipped templates, built-in fallback guidance, worker and OpenSpec skills, and applicable transition tool guidance. Preserve the daemon-managed republish path for edits while already `proposed`.
- Add rendered prompt regression coverage for bound and unbound tickets and resumed planning. Compare the instructed transitions with the shared transition rules and verify mode-specific planning directions.

## Risks / Trade-offs

- Multiple guidance surfaces can drift independently. Cover shipped and fallback rendering and check the skill and tool descriptions for contradictory instructions.
