## MODIFIED Requirements

### Requirement: Only an askable, human-owned decision may be recorded from the human's message

`weave_decision_answer` SHALL answer a decision the weaver owns exactly as it does today. For a
decision owned by the human, it SHALL accept the answer only when the decision's kind is one an
agent may raise — the values of `ASKABLE_DECISION_KINDS`: `question`, `concern`, and
`gate_finding`. Secret-bearing cards SHALL refuse relay in every relay mode, including explicit
prose-answer mode. Every other human-owned kind — the generic `approval`, `plan_approval`,
`merge_approval`, `hire_approval`, `discard_approval`, `retry_approval`, and `action_approval` —
SHALL be refused with the same `forbidden` error the tool already returns for a human-owned
decision, and SHALL write nothing.

The set of acceptable kinds SHALL be read from the exported `ASKABLE_DECISION_KINDS` constant
rather than a second list typed into the handler, so a decision kind added later is refused by
default until it is deliberately made askable.

#### Scenario: A human-owned question is recorded from the human's message

- **WHEN** the weaver calls `weave_decision_answer` on a human-owned `question`, naming the inbound
  human message the answer came from
- **THEN** the verified prose is recorded as an answer when eligible or in explicit prose-answer
  mode, and otherwise as a pending response when structured completion is required

#### Scenario: A human-owned concern is recorded from the human's message

- **WHEN** the weaver calls `weave_decision_answer` on a human-owned `concern`, naming the inbound
  human message the answer came from
- **THEN** the verified prose is recorded as an answer when eligible or in explicit prose-answer
  mode, and otherwise as a pending response when structured completion is required

#### Scenario: A human-owned gate finding is recorded from the human's message

- **WHEN** the weaver calls `weave_decision_answer` on a human-owned `gate_finding`, naming the
  inbound human message the answer came from
- **THEN** the verified prose is recorded as an answer when eligible or in explicit prose-answer
  mode, and otherwise as a pending response when structured completion is required

#### Scenario: Every approval kind is refused

- **WHEN** the weaver calls `weave_decision_answer` on a human-owned decision of any approval kind —
  `approval`, `plan_approval`, `merge_approval`, `hire_approval`, `discard_approval`,
  `retry_approval`, or `action_approval` — however the human phrased the answer in chat
- **THEN** the call is refused as forbidden, the decision is unchanged, and nothing is written

#### Scenario: A decision the weaver owns is unaffected

- **WHEN** the weaver calls `weave_decision_answer` on a decision it owns
- **THEN** it is answered exactly as it was before this capability existed

### Requirement: A relayed answer closes the card, wakes the asker, and is the record

For cards permitting free text with no required fields, and for a verified prose relay in explicit
prose-answer mode even when inputs are required or free text is disabled, recording a relayed answer
SHALL behave exactly as answering the decision any other way: the decision SHALL leave `open` and
become `answered`, a `decision.answered` event SHALL be emitted, and the agent that asked SHALL be
woken with the answer. The decision SHALL read as the record of what was decided.

In explicit prose-answer mode the recorded answer SHALL keep the human's words verbatim with the
existing relay provenance, and structured answer inputs SHALL stay unset rather than fabricating
values for required fields.

#### Scenario: The card closes

- **WHEN** the weaver records the human's answer from their message
- **THEN** the decision's status becomes `answered` and it no longer appears among the open cards

#### Scenario: The asker is woken

- **WHEN** the weaver records the human's answer from their message
- **THEN** the agent that asked the decision is woken with the recorded answer

#### Scenario: The answer is the record

- **WHEN** the decision is read back after a relayed answer
- **THEN** it shows the human's words as the answer, marked as relayed, exactly as a directly
  answered decision shows its answer

#### Scenario: A structured card closes with explicit prose answer

- **WHEN** the weaver relays a verified human message with explicit prose-answer mode on a card
  whose required inputs would otherwise leave it pending
- **THEN** the decision becomes `answered` with the exact message body as answer text, relay
  provenance set, `answerInputs` absent, the asker woken, and a `decision.answered` event emitted

### Requirement: Relay evidence and guidance

Core SHALL restrict relays to the workspace weaver on open human-owned ASKABLE_DECISION_KINDS without secret inputs. It SHALL require a nonblank inbound human message in that weaver's workspace thread, no older than the decision, with compatible project scope and an unambiguous decision reference in the message or its direct outbound weaver reply target in the same thread. It SHALL use the exact stored body, refuse mismatched caller text and supplied input values, and accept a mapped option only on a prose-eligible card with explicit unambiguous evidence of that selection. Refusals SHALL have no side effects. Tool and skill guidance SHALL explain linking, message-only submission, pending versus completed results, explicit prose-answer mode for mandatory structured cards, and when to use the card.

#### Scenario: Message ID alone suffices

- **WHEN** a human replies to a linked plain question and the weaver supplies only the decision and message IDs
- **THEN** the recorded answer preserves the exact stored body, writer, human authorship and source link

#### Scenario: Unrelated or altered message

- **WHEN** a same-workspace message lacks a link, targets another decision, conflicts with the caller transcription or fails to support a proposed key
- **THEN** no response or answer is written

#### Scenario: Protected decisions

- **WHEN** a relay targets any approval or any card containing a secret field
- **THEN** the service refuses it before recording prose, settling secrets or acting on an approval

### Requirement: Prose on mandatory structured decisions remains a response

When any input is required or free text is disabled, a verified prose relay SHALL, by default,
preserve the exact words and provenance as a separate readable response and return an explicitly
pending outcome. It SHALL leave the decision open with answer fields untouched, without supplying
choices, granting consent, dismissing, remembering an answer or emitting answer events or wakes.
Only explicit completion or dismissal by the human SHALL count as such in that default mode. Later
resolution SHALL retain response history.

When the weaver explicitly passes `relayMode: "answer"` on such a verified relay, the prose SHALL
instead close the decision as `answered` with the exact words and existing provenance, leaving
required input values unset rather than inventing them. That explicit mode SHALL NOT apply to
secret-bearing cards or approvals, SHALL still refuse caller-supplied input values and
unsupported option mappings, and SHALL require a relay message.

#### Scenario: Provider confirmation declined

- **WHEN** the human declines provider contact and asks for alternatives without the required explanation and product reference
- **THEN** the response is preserved once even after retry and confirmation remains unset

#### Scenario: Definitions rejected and later dismissed

- **WHEN** the human rejects the two audience categories without selecting periods
- **THEN** neither choice nor an option key is recorded and the card remains open
- **AND** later explicit dismissal retains the response and results in the usual withdrawn state and dismissed wake without an answer

#### Scenario: Affirmative prose lacks required values

- **WHEN** a human expresses agreement without completing mandatory fields
- **THEN** the response stays pending until the human resolves the card and a later valid submission records only the submitted values

#### Scenario: Required text answered explicitly in prose

- **WHEN** a human replies in prose to a card whose required text input is the question and the weaver relays that linked message with explicit prose-answer mode
- **THEN** the card is answered with the exact prose as answer text, no fabricated `answerInputs` value, and relay provenance

#### Scenario: Required single-choice answered in prose without selection

- **WHEN** a human replies in prose that selects no choice on a card with a required single-choice input and the weaver relays it with explicit prose-answer mode
- **THEN** the card is answered with the verbatim prose, no choice key or fabricated `answerInputs` is recorded, and normal required-choice validation on direct answers is unchanged

#### Scenario: Secret input is never stored in prose

- **WHEN** a human-owned card carries a secret input and the weaver attempts a relay with explicit prose-answer mode
- **THEN** the call is refused as forbidden, the decision stays open, and no prose response, secret value or answer is written

#### Scenario: Explicit mode requires a relay message

- **WHEN** `relayMode: "answer"` is supplied without naming an inbound human message or on a decision the weaver owns
- **THEN** the call is refused as validation and nothing is written

## ADDED Requirements

### Requirement: Relay refusals are actionable

Relay and human-owned input refusals SHALL tell the caller what to do next rather than only that
the card is wrong: pass `relayMessageId` alone with `relayMode: "answer"` to record the human's
verbatim prose when required fields cannot be filled, or complete the card; a secret input must be
entered on the card and is never relayed in prose. A pending relay result SHALL also indicate that
explicit prose-answer mode is available.

#### Scenario: Supplying inputs on a human-owned card

- **WHEN** the weaver passes `inputs` for a human-owned decision
- **THEN** the refusal names the card-only limitation and points to `relayMessageId` with explicit
  prose-answer mode or the card

#### Scenario: Supplying a key on a structured-only card

- **WHEN** the weaver relays with an option key on a card whose required inputs or disabled free
  text would leave it pending
- **THEN** the refusal explains omitting the key for a pending response or using explicit
  prose-answer mode without filling required fields

#### Scenario: Protected card refusal names the card

- **WHEN** a relay targets an approval or secret-bearing card
- **THEN** the refusal states the human card is required, including that secrets are never relayed
  in prose
