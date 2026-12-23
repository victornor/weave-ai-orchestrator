## 1. Resolve transition blockers

- [ ] 1.1 Resolve transition blocker references within the workspace before writes or side effects, report the offending reference on lookup failure, and use distinct canonical IDs for cycle checks and atomic status and relation writes.
- [ ] 1.2 Document accepted blocker reference formats on the Weave transition tool.

## 2. Verify behavior

- [ ] 2.1 Add regression coverage for identifiers, internal IDs, mixed valid references, aliases, cycle rejection, and mixed valid and unknown or cross-workspace references preserving status and existing blockers.
- [ ] 2.2 Run targeted ticket tests, lint, and the full project test suites with capped parallelism.
