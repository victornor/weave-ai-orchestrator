## Why

A human can answer a question card in chat rather than on the card. When the card has a required
input (for example a required text field), VS-1092 preserves that prose only as a pending response:
passing `inputs` is refused as card-only and a plain relay leaves the card open, so the weaver cannot
record the human's answer and the relay loop stays stuck. Approvals and secrets must remain
card-only, and required inputs must keep gating normal card and direct answers.

## What Changes

- Add an explicit prose-answer relay mode (`relayMode: "answer"`) to `weave_decision_answer` for
  human-owned askable decisions. In that mode the verified human message's verbatim prose closes the
  card as the answer with existing relay provenance, without fabricating or filling required
  `answerInputs`.
- Keep the default behavior unchanged: a prose relay on a card with required inputs or disabled
  free text still records a pending response and leaves the card open.
- Keep approvals and every card carrying a secret input refused for all relay modes; secrets are
  never recorded in prose.
- Make relay/input refusal errors actionable by naming the next step (relay the message with
  `relayMessageId` and `relayMode: "answer"`, or complete the card).
- Update the tool description and weaver skill guidance to explain the explicit mode, and test
  required text, required `single_choice` and secret inputs.

## Capabilities

### New Capabilities

### Modified Capabilities

- `human-decisions/relayed-answers`: records when a structured card may close from explicit prose
  relay mode, keeps default pending behavior, and requires actionable refusal messages.

## Impact

Core decisions service answer path, server MCP tool schema/description/handler, weaver skill
guidance and core/server tests. No database migration, UI change or change to card/direct answer
validation.
