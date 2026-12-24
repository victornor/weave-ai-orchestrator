## Context

The installed current symlink pointed to 20261219-054354-cfc0fea150 when checked. The server process launched via current at 22:59:58 UTC on December 23. The two reports followed around 40 seconds later. The release predates VS-1044 (bcc6cc49), which preserves structured MCP failures and traces interruptions on main but supplies no send receipt lookup.

In daemon.ts the loopback listener binds and receives dependencies before workspace loading. The daemon starts restart announcements after listener setup. The timestamps alone cannot establish a readiness race. restart-notice.ts claims the boot and posts the primary line before enqueueing the system wake. The subsequent ordinary weave_human_send may follow an unrelated origin thread or return primary-thread acceptance without an ID. A lost response can conceal a committed transaction. No startup sleep or output matching is justified.

## Goals / Non-Goals

Recover one separate summary per workspace and boot during MCP interruption while preserving the original line, wake and outage reporting. Keep first boot, upgrades, ordinary chat, and channel retries unchanged. Exclude daemon crashes during announcement, live probes, deployment and provider-level exactly-once guarantees.

## Decisions

1. Capture the system line's stored thread and message IDs from the existing primary notification path in the restart wake. Retain the daemon boot claim and wake key. Pin the destination even if primary selection changes.
2. Add a Weaver-only MCP tool weave_restart_summary with check and submit operations selected by bootAt. Resolve the matching system daemon.restarted wake from the authenticated run's actual claimed wake IDs including bundled entries. Avoid the queued-wake fallback in bundledWakes. Verify the system outbound notice in that workspace and thread. Missing or legacy evidence produces an explicit inspection instruction. Accept only summary text for submit, with no arbitrary target, reply link, attachments or caller key. A dedicated operation keeps generic writes unchanged.
3. Derive a reserved summary key from bootAt in the workspace database. Reuse migration 0020's unique (thread_id, idempotency_key) index. Check direction and authorship before accepting a match, failing closed on collisions. Look up and insert inside the outbound transaction before any side effects. Return the winning row on duplicate or race, even for changed prose. Emit one event and one activity for a new row only. Check is read-only. Return absence or stored thread/message IDs and current delivery status. Web storage is locally visible. External pending or failed rows need channel inspection, never another summary.
4. Give restart-specific instructions precedence over generic send and retry advice in both rendered guidance and skill. Check first, submit on absence. After transport loss or malformed acknowledgement, perform at most two read-only checks for recovery. Allow at most one further keyed submission on verified absence, then check if ambiguous. Respect explicit refusals. Never replay a generic write. On unresolved status record workspace, boot, known IDs and inspection steps in the run report and use existing incident reporting when available. Operators can inspect primary history and channel state even after the run ends.

## Risks / Trade-offs

Recovery depends on an active Weaver turn regaining MCP access. Continued outage leaves a documented unknown outcome. No independent background sender is introduced. Test with temporary databases and mocked transports, including a committed request whose response is dropped and two concurrent submissions. Count actual visible rows, events and channel work separately. No live sends, credentials or daemon restarts.
