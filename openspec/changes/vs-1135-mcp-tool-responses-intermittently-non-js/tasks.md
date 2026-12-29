## 1. MCP envelope and retry behavior

- [ ] 1.1 Normalize reserved Weave MCP failures in the built-in client/loop: transport, timeout, HTTP/protocol and malformed or non-envelope results become `{ ok: false, error }` JSON envelope text with `isError: true`; mutations are non-retryable and reads map transient failures to retryable `unavailable`.
- [ ] 1.2 Expand the explicit verified read-only allowlist for single retry after transient connection loss within the original budget to include `weave_briefing`, `weave_run_inspect`, `weave_run_list`, `weave_ticket_get`, `weave_ticket_list`, `weave_worker_list`, `weave_worker_get`, `weave_decision_get`, `weave_thread_message_get`, `weave_worktree_status` and `weave_project_list` alongside the existing ticket read tools; keep writes, batches, timeouts, HTTP errors, knowledge reads, inbox and other servers excluded.
- [ ] 1.3 Add regression tests for structured envelopes on transport failure, timeout, mutation failure and malformed server text, plus retry/no-retry matrix for the expanded read-only set and a scripted loop test where the model receives valid JSON envelope text.
- [ ] 1.4 Update `docs/OPERATIONS.md` MCP failure section to describe envelope normalization and the expanded retry allowlist.

## 2. System-wake human send thread resolution

- [ ] 2.1 Replace the `weave_human_send` omitted-thread path with a resolver that picks a valid weaver-visible human-visible wake thread (human message wake preferred), otherwise the workspace primary human thread (creating the web primary if none), and always sends through `threads.outbound`.
- [ ] 2.2 Return the stored message identity (`messageId`, `threadId`, `deliveryStatus`) and resolution source (`wake` | `primary`); keep explicit `threadId` behavior and structured `not_found` on unknown threads with no write.
- [ ] 2.3 Add regression tests covering a system wake with no `threadId` landing in the primary thread and appearing in `thread_messages`, a human-message wake thread being used, foreign/planner wake thread fallback, explicit thread id, unknown explicit id, and a failed send storing nothing.

## 3. Decision review binding and human-owned decision read

- [ ] 3.1 On review of an open `merge_approval`, resolve the delivery/approval head, record it as `weaverReviewedHeadSha`, refresh the open card context and stored merge-binding head to that resolved head when different (preserving url/branch/base/method), emit the decision update event, and report the head plus whether the binding was refreshed in the tool response; handle unresolved heads without failing the mark.
- [ ] 3.2 Add core weaver-scoped `decisionState` lookup and extend `weave_decision_get` to return the sanitized read-only state view for human-owned decisions while preserving the worker question form path and foreign-workspace `not_found`; exclude secret values, secret names, defaults and answer authority.
- [ ] 3.3 Add regression tests for review after a PR head move updating card context/binding and response, unchanged head, unresolved head, plan/action cards carrying no head, human-owned decision state with review/answer/binding data, secret exclusion and foreign-workspace refusal.
- [ ] 3.4 Update tool descriptions and skill references (`skills/weave-ai-worker/references/tools.md`, weaver guidance as needed) for `weave_decision_get`, `weave_decision_review` and `weave_human_send` resolution behavior.

## 4. Verification

- [ ] 4.1 Run targeted tests for changed packages, then `pnpm lint && pnpm typecheck` and the full `pnpm test` (both core/server and UI suite blocks), recording both blocks verbatim in the report.
- [ ] 4.2 Validate the OpenSpec change with `openspec validate vs-1135-mcp-tool-responses-intermittently-non-js --strict` and deliver the implementation through the ticket PR.
