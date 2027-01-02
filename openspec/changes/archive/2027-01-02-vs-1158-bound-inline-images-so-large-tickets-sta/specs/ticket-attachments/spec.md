## MODIFIED Requirements

### Requirement: Ticket reads expose reviewable attachment evidence

The human ticket detail response SHALL include attachment metadata and links. For authorized workers and weavers, `weave_ticket_get` SHALL retain ticket fields, blockers, children, documents and all attachment metadata and links. It SHALL append readable images as MCP image blocks in attachment order within a 32 MiB serialized response budget, accounting for base64, text, structured content and protocol overhead. It SHALL skip images known to exceed the remaining budget before reading their bytes. Each omitted image SHALL be identifiable by ID and reason. If metadata alone exhausts the budget, the tool SHALL return it without images. Artifact body restrictions SHALL remain unchanged.

The optional `imageAttachmentId` SHALL restrict image inclusion to that attachment of the authorized ticket in the run's workspace, subject to the same budget. The tool SHALL refuse unknown, unrelated and non-image selections before reading bytes.

#### Scenario: The weaver reads a ticket with an image attachment
- **WHEN** a worker or weaver reads an authorized ticket with small PNGs
- **THEN** the result lists labels, media types, sizes, checksums and URLs and returns the original images in order

#### Scenario: A large ticket remains readable
- **WHEN** 35 screenshots would exceed 67,108,864 serialized bytes and the ticket metadata fits the budget
- **THEN** the full response fits within 32 MiB, lists every attachment and identifies images skipped for size

#### Scenario: Inspect a skipped image
- **WHEN** an authorized caller selects a previously skipped screenshot that fits individually
- **THEN** only its original image bytes are included and every attachment remains discoverable

#### Scenario: A file is missing or individually too large
- **WHEN** a default or selected read encounters a missing file or an image larger than the budget
- **THEN** metadata remains available and the affected image is marked unavailable or over budget respectively without partial image content

#### Scenario: Unauthorized selection
- **WHEN** a worker requests a different project's ticket or a caller supplies another workspace's or ticket's attachment ID
- **THEN** access is refused without reading the targeted file
