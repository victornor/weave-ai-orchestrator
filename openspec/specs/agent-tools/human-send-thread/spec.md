# agent-tools/human-send-thread Specification

## Purpose
Defines how the weaver's `weave_human_send` chooses the destination thread when `threadId` is omitted,
including for system wakes, and guarantees that a successful send is stored in `thread_messages` and
identified in the tool result.

## Requirements

### Requirement: Omitted threadId resolves to a weaver-visible human thread

When `weave_human_send` is called without `threadId`, the daemon SHALL resolve a destination thread in
this order:

1. a thread id carried by one of the turn's bundled wakes that resolves in this workspace and is a
   human-visible thread the weaver can write to, preferring a `human_message` wake over other wakes;
2. otherwise the workspace's primary human thread;
3. if no primary human thread exists, create the workspace's web primary thread for the send.

A wake-supplied thread id that is unknown, belongs to another workspace, or belongs to a non-human or
other-agent thread SHALL be ignored for this resolution rather than written to. An explicitly supplied
`threadId` SHALL be honoured unchanged and an unknown value SHALL fail with the structured `not_found`
error while storing nothing.

#### Scenario: A system wake omits threadId

- **WHEN** the weaver's turn was woken by a system wake whose payload has no `threadId` and it calls `weave_human_send` without `threadId`
- **THEN** the message is sent to the workspace's primary human thread and appears in that thread's recorded messages

#### Scenario: A human message wake carries the thread

- **WHEN** the turn was woken by a human message in a weaver-owned thread and `threadId` is omitted
- **THEN** the reply is sent to that thread and resolution reports the wake as its source

#### Scenario: A wake names a foreign or other-agent thread

- **WHEN** a bundled wake carries a thread id that is missing, from another workspace, or owned by a planner
- **THEN** the send falls back to the workspace primary human thread and does not write into the named thread

#### Scenario: Explicit threadId is honoured

- **WHEN** `threadId` is supplied explicitly
- **THEN** the message is sent to exactly that thread and an unknown thread id returns a structured `not_found` error without storing a message

### Requirement: A successful human send reports the stored message and is recorded

Every successful `weave_human_send` SHALL write the message through the thread outbound path so a row
exists in `thread_messages` for the resolved thread, and its result SHALL identify the stored message
with `messageId`, `threadId`, `deliveryStatus` and the resolution source (`wake` or `primary`) when
`threadId` was omitted. The stored message SHALL be visible to subsequent thread message reads for
that thread.

#### Scenario: System-wake summary is stored and identifiable

- **WHEN** the weaver sends a summary during a system wake without `threadId`
- **THEN** the response contains the stored message id, thread id and delivery status, and reading the thread's messages returns the same message

#### Scenario: Send failure stores nothing

- **WHEN** the resolved thread cannot be used and the send fails
- **THEN** no outbound row or channel delivery is stored, and the tool returns a structured `ok: false` envelope naming the reason
