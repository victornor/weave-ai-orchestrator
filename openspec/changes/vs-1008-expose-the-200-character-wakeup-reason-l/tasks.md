## 1. Tool metadata

- [ ] 1.1 Add the inclusive 1–200 character range to the worker-facing reason description in `packages/server/src/tools.ts`.

## 2. Verification

- [ ] 2.1 Verify the generated worker tool schema advertises the range and the scheduling tool accepts a 200-character reason and rejects a 201-character reason without enqueueing it.
- [ ] 2.2 Run the repository's tests and lint before delivery.
