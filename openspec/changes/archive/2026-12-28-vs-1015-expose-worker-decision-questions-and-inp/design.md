## Context

The decision service queues a system wake with a decision ID and ticket ID. The inbox currently places it in the general wake bucket. The weaver already has an answer tool that accepts keyed input values and validates them through the decision service.

## Goals / Non-Goals

Provide a reusable read-only form for the original wake and later relay. Keep human-facing delivery, decision ownership, and answer handling on their existing paths.

## Decisions

- Add a weaver-only `weave_decision_get` tool. Use one workspace-scoped loader and projection for lookup and inbox enrichment. Enforce authenticated weaver identity, decision owner and askable kind using persisted records and the existing ownership conventions for worker asks. Treat unavailable and out-of-scope decisions as unavailable to callers.
- Enrich matching system wakes using their decision IDs and current records. Preserve wake IDs, payloads and bucket placement for existing consumers. An unavailable decision leaves the original wake intact. Resolve at read time so the same policy covers already-queued wakes and the weaver can see if a decision has closed.
- Explicitly select fields for the form and each nested input, option and choice. Include a secret input's form requirements while excluding its registration name and all answer data. Keep the existing secret collection and answer rules for any human-facing relay.
- Describe the lookup in the agent tool catalog alongside the existing answer tool so it is discoverable on subsequent turns.

## Risks / Trade-offs

- Looking up a decision on wake adds a scoped read. Only eligible wake entries need enrichment.
- A decision can close after its form is read. Current status helps the weaver detect stale requests and existing answer validation remains authoritative.
