## Context

The tool resolves the target ticket before invoking the transition service. The service passes blocker strings directly to cycle detection and relation insertion. The service already has a workspace-scoped lookup for internal IDs and case-insensitive identifiers.

## Goals / Non-Goals

Support both blocker formats at the shared transition entry point. The scope is transition requests.

## Decisions

Resolve each supplied reference with the existing lookup before any transition writes or side effects. Use a blocker-specific not-found error that names the reference and explains the workspace requirement. Use the same error for missing and foreign references to avoid disclosing tickets in other workspaces.

Use canonical IDs for cycle detection and relation writes. Deduplicate after resolution so both forms of the same ticket produce one relation. Keep the existing distinction between an omitted list and an empty list. Include blocker replacement in the transaction that updates ticket status.

## Risks / Trade-offs

Resolution adds one workspace-scoped lookup per supplied reference. Tests will check the persisted relation IDs and the unchanged status and relations after rejection.
