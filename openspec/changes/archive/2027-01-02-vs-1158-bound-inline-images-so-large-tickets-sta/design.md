## Context

The ticket handler in packages/server/src/tools.ts eagerly reads every image. The MCP response in mcp.ts carries the JSON envelope twice, once escaped as text and once as structured content, plus image blocks. The existing upload cap is 10 MiB per file.

## Goals / Non-Goals

Preserve ordinary reads, bound image I/O and response growth, and make each screenshot independently reviewable. Leave stored data, human routes, inbox behavior, list truncation and transport configuration alone. Use synthetic data only.

## Decisions

- Extend the existing get schema with an optional imageAttachmentId. This reuses readTicket, workspace-local ticket attachment lookup and existing tool permissions. A separate endpoint would duplicate those checks. Resolve only by membership in the owning ticket's list. Reject absent IDs as not_found and non-images as validation errors.
- Add an imageOmissions array only when needed, with attachmentId and reason (budget, unavailable or not_selected). Remaining image rows map to blocks in list order. A failed file read leaves other images eligible.
- Target 32 MiB, half the observed ceiling. Measure UTF-8 bytes of the metadata envelope including both representations, reserving worst-case omission entries and space for JSON-RPC framing. Include each block's serialized wrapper, comma and 4 × ceil(byteSize / 3) base64 bytes. Share response shaping or sizing logic to avoid drift. A count limit alone cannot handle variable image sizes.
- Skip unselected and over-budget files before opening them. For candidates, check actual size on the opened file and bound reads to the expected length, closing on all paths. Treat stale sizes or short reads as unavailable. Never return partial bytes. Verify the complete serialized JSON-RPC response in tests.

## Risks / Trade-offs

Conservative reservations may defer a borderline image to a selected read. One normal upload fits comfortably on its own. Metadata alone may exceed the target for unrelated reasons. Preserve it and omit all images in that case. Arbitrary ticket text pagination is outside this change.
