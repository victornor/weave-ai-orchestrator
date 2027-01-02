# ticket-attachments Specification

## Purpose
Lets an agent attach a real file already present in its allowed workspace or worktree to a ticket
without routing the file's bytes through model output, and lets reviewers inspect those bytes from
the ticket surface or an authorized ticket read.

## Requirements

### Requirement: An agent can attach a file by path

The agent tool `weave_ticket_attachment_put` SHALL accept a ticket id, a filesystem path, and an
optional display label. The server SHALL read the file itself, store it under a generated storage
name, and return an attachment id, stable ticket-scoped URL, display label, detected media type,
byte size, and SHA-256 checksum. The request SHALL never require file bytes or base64 content in the
tool input.

#### Scenario: A worker attaches a PNG and verifies it

- **WHEN** a worker calls the tool with a valid PNG path on its own worktree
- **THEN** the call succeeds, the returned byte size equals the source file size, the checksum is
  the SHA-256 of the source bytes, and a subsequent authorized read returns the identical bytes

#### Scenario: The label defaults safely

- **WHEN** the worker omits the label
- **THEN** the stored display label is the sanitized basename of the supplied path, and that label
  is never used to construct a storage path

### Requirement: Attachment paths use the existing explicit allowlist

The tool SHALL resolve a supplied path through its real path and accept only a regular file inside
the workspace knowledge tree, a project clone, a worker worktree already allowed by outbound
attachments, or the acting agent's own home directory. The acting agent's home SHALL mean only the
home of the agent making the request — the live worker home under `workers/<agentId>` or the retired
one under `archive/workers/<agentId>` — never another agent's home and never the workspace root. The
home allowance SHALL be guarded: the candidate and the home SHALL be compared after resolving
symlinks, not lexically, and a path resolving under the home SHALL be refused when any segment
relative to the home is hidden (a dotfile or dot-directory), so the runtime's own config tree is
never attachable even when part of it symlinks elsewhere. Symlinks resolving outside those roots, any
`.git` path segment, unreadable/non-regular paths, and files over the outbound per-file cap SHALL be
rejected by name before any row or file is written. Validation SHALL be all-or-nothing for the
request. The outbound chat attachment allowlist SHALL NOT be widened by this change.

#### Scenario: A path outside the allowlist is refused

- **WHEN** a worker names a readable file outside the knowledge, project, worker-worktree and its own
  home roots
- **THEN** the call fails with a validation error naming that path, and no attachment is stored

#### Scenario: A large real screenshot is accepted within the cap

- **WHEN** a worker names a valid image larger than the former base64 tool-call payload but within
  the outbound per-file cap
- **THEN** the call succeeds without requiring the worker to transcribe or resize the image

#### Scenario: A capture saved in the worker's home is attachable

- **WHEN** a worker writes a render into its own home directory outside `work/` and names that path
- **THEN** the call succeeds and the stored bytes are the render's bytes

#### Scenario: Another agent's home is not attachable

- **WHEN** a worker names a file inside a different worker's home
- **THEN** the call fails with a validation error naming that path, and no attachment is stored

#### Scenario: The home's runtime config is not attachable

- **WHEN** a worker names a dotfile or a file inside a dot-directory under its own home
- **THEN** the call fails with a validation error, and no attachment is stored

#### Scenario: A symlink in the home that escapes it is refused

- **WHEN** a symlink inside the worker's home points outside the home to a file on the rest of the
  host
- **THEN** the call fails with a validation error, and no attachment is stored

### Requirement: Ticket attachments are scoped and safely served

Attachment bytes SHALL be stored outside static content under a server-generated key. A human web
session SHALL be able to fetch an attachment only through its owning ticket's authenticated route;
unknown attachment ids, another ticket id, agent run credentials, and another workspace SHALL not
reveal the bytes. Image media types SHALL render inline, while other types SHALL be offered as a
download with the stored display label.

#### Scenario: A reviewer opens an attached image

- **WHEN** an authenticated human requests the attachment URL for its owning ticket
- **THEN** the response has the stored bytes and media type, includes its byte length, and the image
  can render from the ticket page

#### Scenario: Cross-ticket access is refused

- **WHEN** a request uses the correct attachment id with a different ticket id
- **THEN** the request is rejected as not found and the bytes are not read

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

### Requirement: Attachment metadata and bytes round-trip without silent corruption

The attachment result SHALL be derived from the bytes written and SHALL include enough information
for the producer to detect a mismatch. A failed storage or metadata transaction SHALL not leave an
orphaned attachment row or a reviewable partial file.

#### Scenario: A checksum detects a changed source

- **WHEN** the producer compares the returned checksum with a checksum of the source file it sent
- **THEN** equal checksums and byte sizes establish that the stored payload is byte-identical

### Requirement: The attach affordance tells an agent to attach rendered evidence

The `weave_ticket_attachment_put` tool description SHALL direct an agent to attach rendered evidence
to the ticket rather than cite a filesystem path, and SHALL name the agent's own home directory as an
accepted place to save a capture and attach it from. The worker skill SHALL carry the same
instruction, so a worker producing a visual change attaches the render before it asks for approval
instead of leaving it in a scratch directory.

#### Scenario: The tool description names rendered evidence

- **WHEN** an agent reads the `weave_ticket_attachment_put` description
- **THEN** it tells the agent to attach rendered evidence to the ticket and that the agent's own home
  is an accepted source

#### Scenario: The worker skill names rendered evidence

- **WHEN** a worker loads the worker skill while preparing a visual change for approval
- **THEN** the skill tells it to attach the rendered evidence to the ticket so the approval card can
  show it
