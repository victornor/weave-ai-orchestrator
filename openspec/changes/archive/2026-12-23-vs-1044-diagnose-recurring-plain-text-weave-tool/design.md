## Context

Incidents 01MAFXN1KM9DC8GX24M33SNHJV and 01MAEE15TQV2B0MRHK87J2QNCD are summarized on VS-1044. This worker has no incident reader. A read here returned structured not_found for a missing report. That confirms one handled path only. Neither the original runtime nor the first send's fate is established.

## Goals / Non-Goals

Locate failures relative to dispatch, keep recoverable errors machine-readable and prevent replay. Exclude live probes, changes to channel delivery, global retry policy, new persistence and external CLI changes.

## Decisions

- Trace sanitized evidence available at apply time. In server/src/tools.ts runTool catches handler errors. In server/src/mcp.ts encoding happens afterward. Exercise the installed SDK through isolated HTTP requests, capturing actual response shapes before writing assertions. Use the existing JSON mode and typed outcomes. Avoid matching CLI prose. In agent/src/mcp/http.ts HTTP and RPC errors can throw before content folding, so plain text alone cannot establish cause.
- Reproduce encoding failure with an unserializable fake result. Guard result preparation locally and use a constant safe ToolResult fallback with retryable false. Preserve normal metadata, image content, list caps and protocol/auth failures. Keep both outbound and notifyHuman outside any recovery loop.
- Track stage per request in mcpRoutes and the call handler. Use existing logging with server-derived run ID, registered core tool label or fixed unknown, fixed phase/outcome, elapsed time and numeric HTTP status when available. Observe SDK rejection, thrown transport failures and request aborts, removing listeners at completion. Record response preparation at debug level for correlation. Avoid raw errors, URLs, request IDs supplied by clients, payloads and response inspection. Preserve transport behavior on disconnect.
- Document how to compare the last observed stage with sanitized client evidence. Check existing outbound history before considering any manual resend. Report reproduced defects separately from hypotheses in the incident review.

## Risks / Trade-offs

A prepared response cannot prove receipt. Failures before route entry or after handing off the response can remain invisible to the daemon. Missing logs alone prove nothing. Keep routine diagnostics low-volume and tests deterministic using injected faults and fake channels.
