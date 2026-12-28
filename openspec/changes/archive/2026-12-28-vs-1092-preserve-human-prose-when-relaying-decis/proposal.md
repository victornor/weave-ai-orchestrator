## Why

Human replies can reject the premise of a required choice. Today relay validation loses that response, while successful relays can store caller text that differs from the original message.

## What Changes

- Read prose from a verified inbound message. **BREAKING** Refuse unlinked messages, conflicting transcriptions and unsupported option mappings.
- Record a response separately when the card still requires structured completion. Preserve later human answers and dismissals.
- Keep ordinary prose answers available by message ID alone. Keep approvals and secret collection outside relay.
- Align tool guidance and weaver instructions with both outcomes and test the two reported refusal patterns using synthetic data.

## Capabilities

### New Capabilities

### Modified Capabilities

- `human-decisions/relayed-answers` — verify the source and distinguish recorded responses from completed answers.

## Impact

Core decision validation and persistence, decision lookup, server MCP tools, weaver skill and regression tests. No change to direct card submission, worker-owned flows or dismissal semantics.
