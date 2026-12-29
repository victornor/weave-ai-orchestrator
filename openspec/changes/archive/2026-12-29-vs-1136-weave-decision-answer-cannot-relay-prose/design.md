## Context

`weave_decision_answer` already relays a linked inbound human message for a human-owned `question`,
`concern` or `gate_finding` (VS-310/VS-1092). When any input is required or free text is disabled,
the service records the prose as a pending response in `decision_responses` and leaves the card open.
There is no way for the weaver to close such a card with the human's chat reply, while passing
`inputs` is refused as human-card-only.

## Goals / Non-Goals

Goals:

- Let the weaver explicitly close a mandatory structured card with the human's verified verbatim
  prose, with the existing relay provenance and wake, without pretending required inputs were
  filled.
- Keep default pending behavior, approvals, secret inputs and normal card/direct required-input
  validation unchanged.
- Make refusal errors actionable and cover required text, `single_choice` and secret inputs.

Non-goals:

- No automatic mapping or splitting of prose across required fields or choices.
- No change to card UI, dismissal, secret registration, approvals or normal direct answers.
- No database migration or backfill.

## Decisions

1. **Explicit opt-in, not automatic mapping.** Add `relayMode?: 'auto' | 'answer'` to the core
   `answer` input and the `weave_decision_answer` tool. Only `relayMode: 'answer'` closes a card
   whose required inputs or disabled free text would otherwise return pending. Automatic mapping
   would have to guess which field or choice prose answers and would change VS-1092's pending
   contract; an explicit mode leaves the prose unaltered and the required fields honestly unfilled.
2. **No fabricated inputs.** In prose-answer mode `answerInputs` stays null. The decision reaches
   `answered` through the existing transaction with `answerText` equal to the stored message body,
   `answerAuthorKind: 'human'` and `relayedFromMessageId` set. Normal event emission, asker wake,
   side-effect handling and `remember` run as for any answered decision. Existing pending
   `decision_responses` rows are retained as history; answer mode itself does not need to insert
   another response row because the answer row carries the message link.
3. **Validation order stays protective.** `validateRelayMessage` still runs first, so approvals and
   cards with a secret input are refused before anything is written (secret values never enter
   prose). Caller text must still match the stored body, supplied inputs are still refused, option
   key mapping still requires an unambiguous exact selection, and `relayMode` without a relay
   message is refused as validation. Only after those checks does answer mode skip the
   required-input/free-text early return and the `validateAnswerInputs`/`settleSecrets` path.
4. **Actionable refusals.** Update relay and input-passing error messages to name the concrete next
   step: relay `relayMessageId` alone with `relayMode: "answer"` to close with verbatim prose, or
   complete on the card; secrets require the card. The tool also returns a short hint alongside
   `relayOutcome: 'pending'` so the weaver knows the explicit mode exists.
5. **Guidance.** Update the `weave_decision_answer` description and the weaver skill's decision
   answer row to distinguish pending, explicit prose answer and card-only cases.

## Risks / Trade-offs

- A worker expecting `answerInputs` for a required field will receive the prose in `answer.text`
  (and the decision's `answerText`) without that map. This is deliberate: the ticket requires not
  pretending required fields were filled, and the asking worker can read the verbatim answer.
- Callers that omit `relayMode` see exactly the VS-1092 pending behavior; no existing contract is
  broken.
- No migration: the new mode reuses `answerText`, `relayedFromMessageId` and `answerAuthorKind`.
