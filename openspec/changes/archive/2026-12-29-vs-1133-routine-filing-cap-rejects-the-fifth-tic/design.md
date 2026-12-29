## Context

`applyRoutineFilingPolicy` in `packages/core/src/tickets/service.ts` reads the claimed wakes for the conductor's current run. For a `file_work` routine wake it stamps `origin_kind`/`origin_fingerprint` when the caller left them blank, then counts with:

`origin_kind = 'routine' AND origin_fingerprint LIKE 'routine:<rid>:%' AND (created_run_id = ? OR status NOT IN ('done','cancelled'))`

The `OR status NOT IN ('done','cancelled')` branch counts still-open tickets from every earlier fire of the same routine. Four open tickets from earlier fires therefore reduce an eight-ticket fire to four. Separately, a caller supplying its own `originKind`/`originFingerprint` skips the stamping and can create tickets the count never sees.

## Goals / Non-Goals

- Goals: per-fire cap semantics, consistent stamping of routine filings, error reporting limit/filed/remaining, no schema migration.
- Non-goals: changing what counts as a `report` fire, routine concurrency, spend attribution, or adding a new cap on routine definitions.

## Decisions

- **Count only the current run's routine tickets.** Restrict the count with `created_run_id = actor.runId` and drop the `OR status NOT IN (...)` branch. This scopes the cap to one fire's conductor turn, matching `maxTicketsPerFire`.
- **Always stamp routine origin metadata.** For any ticket created on a `file_work` wake, force `originKind: 'routine'` and, when the caller's fingerprint does not already start with `routine:<rid>:`, replace it with a fresh `routine:<rid>:<id>` fingerprint. A caller-supplied fingerprint under the right prefix is kept for deduplication. This makes the count predicate cover every filing.
- **Actionable error.** Reject with a message such as `this scheduled task may file at most 8 ticket(s) per fire (8 filed this fire, 0 remaining)` and details `{ routineId, limit, filed, remaining }`, so the failure explains why filing stopped despite the configured cap.
- **Alternative considered: kernel schema for fire ids.** Not needed; the conductor run already identifies one fire's filings, and a schema change would widen the ticket for no testable gain.

## Risks / Trade-offs

- Two wakes of the same routine coalesced into one conductor run share `created_run_id` and therefore one cap budget. This is rare and consistent with treating the shared turn as one filing window; splitting them would need a per-fire identifier in the ticket row.
- A caller passing a fingerprint under the routine prefix that duplicates an open ticket still hits the existing unique index; that behavior is unchanged.
