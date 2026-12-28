## Context

EmployeeLoop.check inserts a timer event keyed by duty and due time into employee_queue. Each tick calls dispatchEmployee, which reconciles dispatched rows against their wake or coalesced parent before selecting pending work. A terminal failed wake closes its row. Run finalization can leave the agent in error after a non-retryable session failure. The active-only check then blocks every later handoff even though runs/dispatcher.ts accepts both active and error. Supervisor bootRecovery handles interrupted running turns and cannot be relied on to reset a completed failure.

## Goals / Non-Goals

Restore progress for eligible employees with persisted pending duties, including after restart. Keep retries, explicit pauses, runtime login gates, scheduling, and concurrency policy unchanged. No live inspection outside the project, replay, messages or data migration.

## Decisions

- First drive a failed employee turn with a fake runtime and scratch database. Check the run, wake, agent and assignment states at each transition. Model two daily reports and six four-hour checks. The reported timing alone cannot establish the live agent state. If the failure path differs, document the evidence and revisit the plan before broadening recovery.
- Share the dispatcher's idle status definition through a dependency-neutral core module. Use it at the existing employee gate. Resetting agent status would obscure failures and a boot-only repair would leave uninterrupted daemons stuck.
- Keep the transaction, outstanding wake checks, ticket guard, FIFO selection and assignment idempotency key. Only the normal dispatcher claims wakes and starts runs, retaining capacity and credential checks. No independent drain loop.
- Exercise restart by rebuilding services on the same scratch database and running boot recovery. Check recorded assignment IDs at fake runtime start as well as persisted outcomes, including a queued wake surviving restart.

## Risks / Trade-offs

- Broad recovery could override deliberate pauses or duplicate an outstanding wake. Test these boundaries and cancellation with repeated ticks.
- An error may persist across multiple distinct duties. Retain normal failure handling and never automatically requeue a failed assignment. A stranded claimed wake after an engine crash is a different state and must be distinguished during reproduction.
