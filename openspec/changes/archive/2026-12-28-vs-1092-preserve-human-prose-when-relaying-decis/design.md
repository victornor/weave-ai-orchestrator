## Context

The MCP handler rejects human input maps. Core checks message origin but stores caller text and validates required inputs before writing any answer. Thread messages have a reply target and optional project scope. Workspace membership alone cannot establish which card a reply addresses.

## Goals / Non-Goals

Preserve human words and their source even when a refusal supplies none of the required facts. Leave direct answers, human dismissal, approval controls and secret registration unchanged. No intent classifier, automatic dismissal, new UI or historical backfill.

## Decisions

1. Validate in core before any answer side effects. Require the workspace weaver, an open human-owned askable kind, no secret field, and a nonblank inbound human message in the weaver thread created no earlier than the decision. Reject conflicting project scope. Require a unique explicit reference such as `[decision:<id>]` in the message or its stored same-thread outbound weaver reply target. Check both for conflicts. Teach the weaver to include the reference when presenting the question. A ticket number, recent timestamp or matching caller text cannot distinguish simultaneous asks.
2. Use the original stored body including whitespace. Accept identical redundant text only. Never accept relay inputs. Preserve optional mapping on prose cards only for a caller-supplied declared key backed by an explicit selection (the entire reply after removing the reference equals that key or its unique label). Reject unsupported mappings. Never extract keys from sentences, apply defaults or infer intent.
3. If any input is required or free text is disabled, record prose alone as a pending response. Reject key submissions on this path and direct structured completion to the card. Otherwise pass the verified text through normal answer validation and attribution. A pending response cannot authorize an action, wake an asker as answered or create a remembered decision.
4. Add an additive response table with decision ID, unique source message ID, exact body, recording agent and time. The linked message identifies the human. Guard insertion on open status in a transaction and make retries idempotent while open. Expose responses on core decision readback and clearly indicate the open outcome in the tool result. Keep the existing worker-only lookup restricted. Separate storage avoids overwriting responses when a human later answers or dismisses (withdrawn with a dismissal wake). Existing rows have no responses.

## Risks / Trade-offs

Unlinked historical chat and channels without reply metadata need an explicit reference or direct card action. This costs convenience but avoids guessing. Document fallback and return actionable errors without echoing rejected bodies. Treat recorded prose as untrusted human content. Keep old readers compatible through additive fields and retain the new table if rolling back application code.
