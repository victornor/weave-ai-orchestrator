## Context

OpenCode events.ts measures the last completed input plus cache reads and writes. A rejected request may produce no step_finish. The dispatcher checks policy thresholds against previous observations. In engine.ts, timedOut currently wins over adapter errors. Relaunch of a parked worker resumes its session. Both worker routes take the first run by creation time. The incident timestamps and negative duration make clock rollback worth testing, though its cause is unconfirmed.

## Goals / Non-Goals

Recover once without losing durable work or hiding the failure. Keep normal timeout, cancellation, compaction policy and unrelated runtimes intact. Exclude live probes, model changes and edits to other workspaces.

## Decisions

1. Trace session.error through serve-events, JSON fallback and adapter completion. Prefer structured error identity scoped to the failed request. Check existing captured frames and SDK definitions first. Use only captured sanitized bytes for any text matching, including any session-scoped provider log fallback. No guessed regex or dependence on a fixed model limit. A quiet flag would remove needed evidence. Preserve explicit cancellation and success, then prioritize definitive overflow over timeout in finalization.
2. Use a fresh-session handoff. The supported summarize route needs a model request and ordinary failed automatic compaction releases the wake to the same session. A fresh session avoids dependence on that request fitting. Retire only the affected binding via session reset, retaining history. Carry ticket and run IDs, branch, concise progress and pending input references within an explicit size cap. Point to durable originals for omitted detail. Check worktree state before continuing, avoid replaying tool calls, and park if required inputs cannot be recovered safely.
3. Persist the episode using the failed run, linked recovery wake and retry lineage. Commit the recovery disposition with failure handling, deduplicate pending work and check it on dispatch, boot recovery and resume. Preserve the spent attempt through interruption and relaunch until success or explicit remediation. Bypass generic automatic retries for exhaustion. On failure use worker parking and ticket blocking with a specific reason, available counts and instructions to narrow inputs before an explicit fresh retry.
4. Use per-worker turn epoch with deterministic ties for latest lookup. Keep global list sorting intact and bind notifications to the actual failed run. Measure active durations with a monotonic clock and guard persisted timestamp differences in affected reporting paths. Preserve raw timestamps for diagnosis.

## Risks / Trade-offs

A new session loses conversational detail. Keep originals accessible and test outstanding input retrieval and dirty files. A prompt size cap cannot guarantee provider fit, so a second rejection must park. Validate restart boundaries with a reopened scratch database and fake OpenCode only. Rollback must account for pending handoffs before older dispatch code resumes workers.
