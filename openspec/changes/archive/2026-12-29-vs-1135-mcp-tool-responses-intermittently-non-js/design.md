## Context

VS-1091 already made the daemon MCP server encode handled failures and encoding failures as matching JSON in `content[0].text` and `structuredContent`, and gave the built-in HTTP client one bounded retry for two specific safe reads after a socket loss. The remaining incidents cross two layers: the built-in loop turns a thrown MCP transport/timeout error into a plain `Error: ...` tool result before the model sees it, and a system wake without a payload `threadId` falls through to a send path that hides the stored message identity. Separately, decision review records a freshly resolved live PR head but leaves the card's context and stored merge binding naming the older head, and `weave_decision_get` refuses human-owned decisions so the recorded state cannot be checked afterwards.

See `proposal.md` for motivation.

## Goals / Non-Goals

**Goals:**

- Every exercise of a `weave_*` tool from the built-in agent presents one JSON object with `ok` boolean; failures carry `error.code`, `message` and `retryable`.
- Safe read-only Weave tools retry at most once on a transient transport loss within the original timeout budget; mutations and ambiguous calls never retry.
- `weave_human_send` with omitted `threadId` resolves a valid weaver-visible thread deterministically (wake origin when valid, otherwise the primary human thread), writes through `threads.outbound` so `thread_messages` has the row, and returns the stored message id/thread id plus resolution source.
- `weave_decision_review` reports the head actually resolved, and for an open merge card refreshes its context and stored merge binding to match that head; `weave_decision_get` returns a read-only state view of recorded review/answer data for human-owned decisions.

**Non-Goals:**

- Changing retry behavior for external clients (Claude, Codex, OpenCode) whose transport is their own.
- Making writes idempotent beyond the existing keyed writes, or auto-retrying any mutation after an uncertain transport failure.
- Adding a new answer path or granting the weaver authority to answer human-owned cards.
- Exposing secret values, secret registration names, or raw internal decision targets in `weave_decision_get`.

## Decisions

### 1. Envelope normalization at the MCP client boundary and in the loop

The built-in loop catches every tool error and converts it with `errorOutput(e.message)`, which is plain text; for MCP tools this leaks a raw string when the client rejects on transport trouble, timeout, HTTP rejection, empty body, malformed JSON, or JSON-RPC error. The fix is to keep the server's guarantee and add a client-side normalizer used for the reserved `weave-ai` server: wrap `callTool` so any thrown transport/protocol/timeout error becomes `{ ok: false, error: { code, message, retryable } }` JSON text with `isError: true`, and if a successful MCP result's text is not a valid `{ ok: boolean }` envelope, replace it with a fixed structured failure instead of passing raw text through. Error code mapping uses existing codes: timeouts and transport unavailability → `unavailable` (retryable true for read-only, false for mutations), malformed/unexpected result → `internal` (retryable false). Mutation failures keep the existing "Check for effects before retrying" caution so no replay is encouraged.

Alternative considered: change only the server. Rejected because the observed incidents include client-side timeouts and dropped connections where the server returned a valid envelope or never responded; the model still saw plain text.

### 2. Expand safe-read retry by explicit verified allowlist

Keep the conservative rule: retry exactly once, only for the reserved run server, only when the failure is a transient connection loss (ECONNRESET/EPIPE/UND_ERR_SOCKET) within the original deadline, never on HTTP errors, malformed replies, timeouts or batch calls. Expand the explicit verified list from two tools to the read-only weaver tools implicated by the incidents and their close read-only peers: `weave_briefing`, `weave_run_inspect`, `weave_run_list`, `weave_ticket_get`, `weave_ticket_list`, `weave_ticket_comments`, `weave_ticket_document_get`, `weave_worker_list`, `weave_worker_get`, `weave_decision_get`, `weave_thread_message_get`, `weave_worktree_status`, `weave_project_list`. Prefer an explicit set over tool annotations because annotations come from arbitrary servers and the client must never infer safety from naming or hints (existing rule). Update `docs/OPERATIONS.md` and the call-failures spec to name the expanded policy.

### 3. Resolve omitted threadId through one weaver-visible thread resolver

`originThreadId` currently returns the first string `threadId` in a wake payload, regardless of which thread it is or whether the weaver can write there. Replace the send path with a resolver: for a weaver, inspect bundled wakes for a thread id that resolves in this workspace and is a human channel thread owned by the weaver (not a planner or other agent thread), preferring a `human_message` wake; otherwise use `threads.primaryThread()`, creating a web primary when none exists. Always send with `threads.outbound` (not `notifyHuman`'s discarded result) so the message row is written and the response returns `{ messageId, threadId, deliveryStatus, source: 'wake' | 'primary' }`. An explicit `threadId` is passed through unchanged and still rejected with structured `not_found` when unknown. The system-wake upgrade summary has no `threadId` on its payload, so it lands on the primary thread and is inspectable in `thread_messages`.

Alternative considered: return an error when a system wake omits threadId. Rejected because the weaver does know the workspace primary thread and the incident showed the summary should be stored there; a structured error remains for the genuinely unresolvable case.

### 4. Review refreshes card binding to the head it records

For a merge approval the review handler already resolves the head the card will land through `approvalDeliveryHead` and stores it in `weaverReviewedHeadSha`. When that head differs from the open card's stored `mergeBinding.sha` and `context`, update the decision row's `context` to the current `mergeCopy(binding)` text and `target.mergeBinding.sha` (keeping the verified url/branch/base/method) inside the same review transaction, then emit the existing `decision.updated` event so the card shows the actual head. The tool response carries the recorded head plus whether the card binding was refreshed; when no head resolves the mark still succeeds with a null head and reports that. Plan and action approvals do not invent a head. This aligns the card copy with `prepareMergeApproval`'s copy check and lets a YOLO/sweep grant and a human answer act on the reviewed head instead of failing on stale copy.

Alternative considered: only add the head to the tool response without touching the card. Rejected because the requirement names card context and the stale stored binding also blocks the approval copy check.

### 5. Human-owned decision read is a separate state view

Add a core `decisionState(agentId, id)` lookup callable only by the workspace weaver and scoped to the workspace. For worker-owned askable decisions, `weave_decision_get` keeps returning the existing worker question form unchanged. For other workspace decisions (including human-owned approvals) it returns a read-only state view: identifiers, kind, owner, title, context, options, `allowFreeText`, recommendation, sanitized input definitions (no secret names/defaults), status, review fields (`weaverReviewStatus`, `weaverReviewedAt`, `weaverReviewNote`, `weaverReviewWaitingOn`, `weaverReviewedByAgentId`, `weaverReviewedHeadSha`), answer fields (`answerKey`, `answerText`, `answerInputs`, `answeredByKind/Id/At`, `answerAuthorKind`, `relayedFromMessageId`, recorded `responses`), and the merge binding (`url`, `branch`, `base`, `sha`, `method`) when present — never secret values and no authority to answer. A foreign-workspace or unknown id stays `not_found`.

## Risks / Trade-offs

- [Normalizing non-envelope responses could hide useful third-party text] → Apply envelope validation and synthesis only to the reserved `weave-ai` server; user MCP servers keep their own text behavior.
- [Refreshing a merge card's binding on review could authorize a head the weaver did not intend] → The recorded head is resolved from the live forge head at review time, the response names it explicitly, and the existing moved-head wake still fires if the head changes again; this matches what `weaverReviewedHeadSha` already recorded.
- [Expanding retry could replay a read with measurement side effects] → Only an explicit allowlist of read-only tools is retried; knowledge reads and writes stay excluded, and retries remain capped at one within the original deadline.
- [Decision state view might expose sensitive values] → Exclude secret registration names, secret values, raw targets and inputs defaults/placeholders; return only the recorded review/answer metadata and merge binding.

## Migration Plan

No data migration. Deploy with the daemon release; existing decision rows without `weaverReviewedHeadSha` read as null and existing cards are unchanged until reviewed. Rollback is the previous release; no schema changes are introduced.
