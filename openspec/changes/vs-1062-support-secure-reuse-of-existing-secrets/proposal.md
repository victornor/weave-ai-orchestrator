## Why

A worker can already have the credential its required question asks for. Today the weaver must supply a value to close that question. Sending the name as a string would replace the stored credential with that string.

## What Changes

- Let the weaver explicitly satisfy a worker question's secret inputs by their declared keys through `weave_decision_answer`.
- Check the asking worker's current role binding, workspace, scope and stored presence at answer time. Record and wake with the declared name alone.
- Keep ordinary answers, human handoffs and approval gates unchanged. No automatic answers, grants, live decision edits or migrations.

## Capabilities

### New Capabilities

### Modified Capabilities

- `human-decisions/answer-inputs` — allow an authorized existing binding to satisfy a required field without registering a value.

## Impact

Core decision validation and secret metadata lookup, the server's weaver tool schema and guidance, and isolated tests. Reuse the input keys visible through VS-1015. No second schema discovery API, UI changes or changes to environment injection.
