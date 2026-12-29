## 1. Core decision service

- [x] 1.1 Extend `DecisionsService.answer` with optional `relayMode?: 'auto' | 'answer'`; reject `relayMode` without a relay message and preserve existing validation order (message proof, caller text, no supplied inputs, option key evidence).
- [x] 1.2 In explicit `relayMode: 'answer'` on a human-owned askable non-secret card whose required inputs or disabled free text would otherwise return pending, close the card as `answered` with verbatim `answerText`, existing relay provenance, `answerInputs` left null, normal event/asker wake and `remember` behavior; keep the default pending path unchanged.
- [x] 1.3 Keep approvals and secret-bearing cards refused before any write in all relay modes, and keep required-input validation on direct/card answers unchanged.

## 2. Server tool and guidance

- [x] 2.1 Add `relayMode` to the `weave_decision_answer` input schema and handler, return `relayOutcome: 'answered'` for explicit prose answers, and add a pending hint; keep supplied `inputs` refused for human-owned cards.
- [x] 2.2 Make human-owned input, structured-key, protected-card and relay errors actionable, naming `relayMessageId` + `relayMode: "answer"` or the human card as the next step.
- [x] 2.3 Update the `weave_decision_answer` tool description and weaver skill guidance to explain pending, explicit prose-answer mode and card-only secrets/approvals.

## 3. Tests and verification

- [x] 3.1 Add core tests for required text, required `single_choice`, secret input refusal, explicit-mode provenance/wake/record-when-remembered, default pending retention, relayMode misuse and actionable refusal messages.
- [x] 3.2 Add server/MCP tests exercising the tool path for explicit prose answer, pending hint, supplied-input refusal and structured-card required input behavior.
- [ ] 3.3 Run targeted tests, typecheck/lint, and the full core/server and UI test suites; report both suite blocks verbatim.
