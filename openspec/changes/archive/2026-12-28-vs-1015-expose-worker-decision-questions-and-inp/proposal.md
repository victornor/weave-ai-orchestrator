## Why

A worker's decision wake carries IDs, so the owning weaver cannot see the full question or the exact keys needed to record an answer. This forced an extra worker exchange in VS-1013.

## What Changes

- Include the worker's question and answer form in the owning weaver's inbox wake.
- Let the owning weaver retrieve the same form by decision ID on a later turn.
- Preserve the existing answer validation and approval rules.

## Capabilities

### New Capabilities

- `human-decisions/worker-question-relay` gives the owning weaver access to a worker's decision form.

## Impact

The agent tools and their regression tests gain a read-only decision view. Existing human decision cards and answer tools retain their current interfaces.
