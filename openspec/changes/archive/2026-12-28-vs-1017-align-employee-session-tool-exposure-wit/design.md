## Context

Employee hiring creates a persistent role session via ensureSession, then inserts the employee under that agent ID. The engine signs the agent kind and ID. MCP and agent HTTP pass both to toolListFor. The shared session list contains all employee names, employeeBlocked removes implementation tools, and handlers enforce additional limits. The existing integration test signs a session token itself. This establishes a working server path for that fixture but leaves the reported worker-only view unexplained.

## Goals / Non-Goals

Match discovery, direct calls, session refresh and daemon-authored instructions. Preserve role MCP configuration, plugin scope, ownership checks and human approvals. No live probes, new grants, plugin installation or changes to scheduling.

## Decisions

1. Exercise hiring through launch using a scratch workspace and fake runtime. Use the actual issued MCP configuration and credentials for discovery and calls. Compare the rendered prompt with returned names. Correct any demonstrated loss of identity at its source. Inferring an employee from assignment text or a role name would give untrusted input authority.
2. Factor a shared selection policy for core names and scoped plugin names accessible to core prompts and server registration without a core dependency on server. Resolve employee membership once per request from workspace data. Fail closed on mismatched identity. Keep first-turn narrowing first, exclude employee-only tools from ordinary sessions and retain employee implementation exclusions. Apply the same selection to direct dispatch with live permission checks. Keep argument-level checks in handlers, including assignment evidence and delegation.
3. Move conditional Services guidance out of stored onboarding text into turn rendering. Name available plugin tools from the scoped registry. Distinguish unavailable discovery from an empty service list. External role MCP servers remain separately configured and their contents cannot be inferred from configuration. Keep duty verification and assignment guidance independent of Services.
4. Pass session identity through the tool contract provider at creation, rotation and turn start. Recompute session definitions instead of caching by kind. Preserve existing caching for invariant kinds and existing stale-session recovery. Hiring creates the session before membership exists, so ensure the first launch records the effective employee contract without discarding a live conversation unnecessarily.

## Risks / Trade-offs

Recomputing session schemas costs work per turn. It avoids stale grants and cross-agent cache reuse. A changed fingerprint may cause a one-time refresh with normal conversation carry-over. A fake runtime verifies the daemon boundary only. Report any remaining client-specific uncertainty separately.
