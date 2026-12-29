## Context

`createTicketsService` already has a workspace-scoped `find(idOrIdentifier)` lookup that matches internal IDs or uppercased identifiers. `transition` resolves `blockedBy` references to canonical IDs through that lookup (VS-1045), but `create` and `setBlockers` only check that each reference exists and then write the raw reference into `ticket_relations.related_ticket_id`. Passing an identifier therefore satisfies the existence check and then fails the foreign key constraint on insert. Creation derives the ticket's project from `assigneeRoleId` only after blocker validation, so blocker project checks must run after project resolution.

## Goals / Non-Goals

**Goals:**
- One resolver used by every `blockedBy` write path: `create`, `transition`, and `setBlockers`.
- Canonical internal IDs everywhere: open-blocker status computation, cycle detection, relation inserts, and activity payloads.
- Actionable rejections that preserve existing state: `not_found` for unknown or other-workspace references; `validation` for a reference in a different project.
- Preserve omitted vs empty list semantics.

**Non-Goals:**
- No schema or relation-table change.
- No change to `parentId` handling, planning draft blockers, or imported workspace data.
- No relaxation of existing transition blockers or relation storage.

## Decisions

- **Shared `resolveBlockers(references, targetProjectId)` helper.** It resolves each reference with `find`, rejects unknown references with `not_found` naming the reference and workspace scope, rejects a blocker whose non-null `projectId` differs from a non-null target `projectId` with `validation`, and deduplicates canonical IDs while preserving order. Alternates considered: separate resolution in each path (risk of drift) or storing raw identifiers (violates FK and spec).
- **Project check only when both target and blocker have a project.** Workspace-level tickets (`projectId` null) can still relate to project tickets; two different non-null projects are rejected.
- **Creation resolves blockers after project derivation and before the write transaction.** Invalid references throw before any ticket row is allocated or inserted, preserving non-creation. `transition` and `setBlockers` already validate before mutating; they pass canonical IDs into cycle checks and writes.
- **Case-insensitive identifiers via existing `find`.** Lowercase aliases resolve to the same canonical ID and dedupe against the internal ID form.

## Risks / Trade-offs

- [Existing callers might rely on cross-project blockers being accepted] → The ticket explicitly requires rejecting other-project references with a validation error; tests cover both identifier and internal ID forms.
- [Error code difference between unknown (`not_found`) and cross-project (`validation`)] → Matches existing VS-1045 contract for unknown/foreign-workspace and gives callers a distinct actionable message for a known-but-wrong-project ticket.
- [Validation ordering on create] → Move blocker resolution after role-based project derivation so derived-project tickets apply the same project check as explicit-project tickets.
