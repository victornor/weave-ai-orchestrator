## 1. Bound ticket image reads

- [x] 1.1 Reproduce the old overflow in a temporary workspace with 35 synthetic screenshot payloads of 1,500,000 bytes each. Establish the encoded baseline above 67,108,864 bytes.
- [x] 1.2 Implement serialized size accounting, bounded file reads and per-ID omission reasons. Preserve ticket data, attachment order and small responses.
- [x] 1.3 Add imageAttachmentId selection after ticket authorization and validate membership and image type before file access.

## 2. Verify and document

- [x] 2.1 For workers and weavers, test small and large MCP reads, measure the full serialized JSON-RPC result against 32 MiB, verify all metadata and decoded selected bytes, and assert skipped files are never loaded.
- [x] 2.2 Cover budget edges, missing files, stale sizes, a single oversized image, invalid and non-image IDs, cross-ticket and cross-workspace IDs and worker project isolation.
- [x] 2.3 Update tool help, docs/API.md and the worker tools reference with omission reasons and selection examples. Run relevant server and storage tests and lint.
