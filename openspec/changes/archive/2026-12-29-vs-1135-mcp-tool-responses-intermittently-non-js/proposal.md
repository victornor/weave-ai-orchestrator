## Why

Weave agent runs intermittently saw raw plain-text errors instead of the documented `{ ok, ... }` JSON envelope from Weave MCP tools, system-wake sends without `threadId` could fail to record or resolve their thread, and a merge-card review could name a different head than the one the card was actually bound to while `weave_decision_get` could not read human-owned decision state. These failures made retries unsafe to judge and bindings impossible to verify from the tools.

## What Changes

- Make every Weave MCP tool outcome reach the agent as the documented JSON envelope, including transport, protocol and timeout failures from the built-in client, and expand bounded single retry to verified read-only Weave tools such as `weave_briefing`, `weave_run_inspect` and `weave_run_list`. Mutations are never auto-retried.
- Make `weave_human_send` resolve an omitted `threadId` reliably for system wakes: use a wake's originating human-visible thread when valid, otherwise the workspace primary human thread; send through the normal outbound path so the message is recorded in `thread_messages`; return the stored message identity and resolution source, or a clear structured error when no thread can be established.
- Make `weave_decision_review` report the actual bound head, refresh an open merge card's context and merge binding to that head when it differs, and extend `weave_decision_get` to read the recorded review and answer state for human-owned decisions without returning a worker form or answer authority.

## Capabilities

### New Capabilities
- `agent-tools/human-send-thread`: resolving the destination thread for `weave_human_send` when `threadId` is omitted and recording the sent message.

### Modified Capabilities
- `agent-tools/call-failures`: Weave MCP calls always deliver the JSON envelope to the model, and verified read-only weave tools recover once from transient transport loss.
- `human-decisions/conductor-review`: a review mark reports the bound head and aligns the card's context and merge binding with the reviewed head.
- `human-decisions/worker-question-relay`: `weave_decision_get` also exposes recorded review and answer state for human-owned decisions while preserving owner-scoped, read-only form access for worker questions.

## Impact

- Agent client and loop MCP handling (`packages/agent/src/mcp`, `packages/agent/src/loop.ts`).
- Weave tool handlers and core services (`packages/server/src/tools.ts`, `packages/core/src/threads/service.ts`, `packages/core/src/decisions/service.ts`, `packages/core/src/tickets/service.ts`).
- Skills/docs describing tool behavior, retry policy and decision lookup; regression tests across `packages/agent`, `packages/server` and `packages/core`.
