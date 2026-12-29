## ADDED Requirements

### Requirement: Weave MCP outcomes always reach the agent as the JSON envelope

For the reserved Weave MCP server, every tool outcome presented to the model — success, handled
failure, or a transport, protocol, timeout or malformed-result failure — SHALL be one JSON object in
the result text with a boolean `ok`; an `ok: false` envelope SHALL carry `error.code`, `error.message`
and `error.retryable` using the documented error codes. Raw plain-text error strings and text-form
tool-call leakage SHALL NOT be presented to the model as the result of a Weave tool call.

A transport or timeout failure of a read-only Weave tool SHALL be encoded as `unavailable` and marked
retryable; the same failure of a mutation SHALL be encoded as a non-retryable error whose message says
to check for effects before retrying. A successful MCP response from the reserved server whose text is
not a valid `{ ok: boolean }` envelope SHALL be replaced with a fixed non-retryable `internal` error
envelope rather than passed through.

#### Scenario: Transport failure on a read tool

- **WHEN** a Weave read tool call loses its HTTP response and no retry applies
- **THEN** the model receives a JSON `ok: false` envelope with code `unavailable`, an explanatory message and `retryable: true`, not a bare `Error:` string

#### Scenario: Timeout on a tool call

- **WHEN** a Weave tool call exceeds its configured call timeout
- **THEN** the model receives a JSON `ok: false` envelope naming the timeout and whether a retry is safe, not raw timeout text

#### Scenario: Mutation failure is never presented as retryable

- **WHEN** a Weave mutation such as `weave_human_send` fails after dispatch may have begun
- **THEN** the model receives a JSON `ok: false` envelope with `retryable: false` and a message to check for effects before retrying

#### Scenario: Non-envelope server text is contained

- **WHEN** the reserved server returns text content that is not a JSON `{ ok: boolean }` envelope
- **THEN** the client presents a fixed non-retryable `internal` error envelope and does not pass the raw text to the model

### Requirement: Verified read-only weave tools recover once from transport loss

The built-in Weave HTTP client SHALL retry at most once, within the original call deadline and caller
cancellation signal, after a transient connection loss for a verified side-effect-free Weave read
tool. The retryable set SHALL include `weave_briefing`, `weave_run_inspect`, `weave_run_list`,
`weave_ticket_get`, `weave_ticket_list`, `weave_ticket_comments`, `weave_ticket_document_get`,
`weave_worker_list`, `weave_worker_get`, `weave_decision_get`, `weave_thread_message_get`,
`weave_worktree_status` and `weave_project_list`. Batches, HTTP errors, malformed replies, timeouts,
writes, knowledge reads, inbox and any other server SHALL NOT be retried.

A retry that also fails SHALL stop within the original budget and return the structured failure
envelope from the client; it SHALL NOT renew the deadline or issue a third attempt.

#### Scenario: Briefing read recovers from a dropped connection

- **WHEN** the first `weave_briefing` request loses its socket before headers and the second attempt succeeds within the original deadline
- **THEN** the tool returns the briefing envelope once, with two HTTP attempts and no duplicate tool dispatch

#### Scenario: Run inspection is retried once

- **WHEN** `weave_run_inspect` encounters a transient socket loss and the retry succeeds
- **THEN** the model receives the successful inspect envelope

#### Scenario: Repeated loss stops at one retry

- **WHEN** both attempts for a retryable read lose their socket
- **THEN** the client stops within the original budget and returns the structured failure envelope

#### Scenario: A write is not retried

- **WHEN** `weave_human_send` encounters the same transient socket loss
- **THEN** no second request is sent and the model receives a non-retryable envelope telling it to check for effects
