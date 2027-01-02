## Why

A ticket with 35 screenshots produced a 69,175,644-byte MCP response. The 64 MiB transport ceiling prevented both the worker and weaver from reading even the ticket fields.

## What Changes

- Keep small ticket reads intact. Limit inline image bytes on larger reads and identify which screenshots were omitted and why.
- Allow callers to select one image by attachment ID on the same authorized ticket read. Preserve the full attachment list and existing ticket data.
- Document the selection workflow and measure serialized responses with synthetic screenshots.

## Capabilities

### New Capabilities

### Modified Capabilities

- `ticket-attachments` — bound automatic image inclusion and support individual inspection.

## Impact

Updates the server tool schema, attachment reading, MCP tests, API documentation and worker tool reference. Storage, uploads, web routes, artifact restrictions and transport limits stay unchanged.
