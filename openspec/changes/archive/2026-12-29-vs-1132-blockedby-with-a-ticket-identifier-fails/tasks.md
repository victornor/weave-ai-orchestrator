## 1. Implementation

- [x] 1.1 Add a shared blocker-reference resolver in the tickets service that resolves internal IDs and case-insensitive identifiers within the workspace, rejects unknown/other-workspace references with `not_found`, rejects other-project references with `validation`, and deduplicates canonical IDs; verify by unit tests through the create/transition/setBlockers paths.
- [x] 1.2 Use the resolver in `transition` and `setBlockers` so cycle checks, status updates, and relation inserts store canonical IDs; verify existing and new ticket lifecycle tests pass.
- [x] 1.3 Use the resolver in `create` after project derivation and before the write transaction, storing canonical IDs and computing initial blocked status from them; verify creation with an identifier blocker succeeds and invalid references create no ticket.

## 2. Tests and Verification

- [x] 2.1 Add tests covering create and transition with identifier, internal ID, mixed/case-insensitive references, unknown/other-workspace ID, cross-project ID, cycle, and atomic rejection preserving state; run the tickets core test file.
- [x] 2.2 Run the core and UI suites with the project's test commands and confirm `openspec validate vs-1132-blockedby-with-a-ticket-identifier-fails --strict` passes.
