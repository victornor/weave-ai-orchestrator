## 1. Verify and apply the compiler update

- [x] 1.1 Recheck #22 author, base, head, full diff and main for duplicate delivery. Verify applicable pins and compiler and platform package provenance against npm.
- [ ] 1.2 Apply only the root and UI TypeScript ranges and corresponding lock changes. Under the design's resource limits verify frozen installation and 7.0.2 in both contexts.

## 2. Restore and verify strict checks

- [ ] 2.1 Capture the upgraded build diagnostics, configure Node declarations explicitly where required and resolve remaining compiler errors without suppressions, runtime changes or reduced coverage.
- [ ] 2.2 Verify pnpm typecheck through UI, lint and separate core and UI suites under the same resource limits. Preserve both result blocks verbatim.
- [ ] 2.3 Review the final diff and prepare one managed PR referencing #22 with the binding reason and verification evidence. Leave #22 untouched.
