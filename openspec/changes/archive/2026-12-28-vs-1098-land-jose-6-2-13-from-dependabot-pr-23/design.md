## Source and delivery

[Dependabot PR #23](https://github.com/victornor/weave-ai-orchestrator/pull/23) targets main at head `3a9530bb41d4995a75a7075bd7c47718eedf5f8f`. Its diff updates only the two jose dependency declarations and lockfile entries. The lockfile integrity matches npm metadata for jose 6.2.13 from the panva/jose repository. Lint, typecheck, core tests, and UI tests passed on the source head.

The daemon binds the PR head branch to the ticket worktree branch. Carry the equivalent update onto the ticket branch against current main and reference #23 in the managed PR. Before opening or landing it, check the source PR and current main to avoid redundant delivery. Leave the source PR under forge ownership and record its observed disposition.

## Verification

Review current manifest ranges, workspace overrides, and lockfile resolutions. Check the final diff and frozen dependency resolution. Run repository lint and appropriate compatibility checks, with final required forge checks on the revision the daemon lands. Serialize heavy local stages with `/tmp/weave-rip-build-serial.lock`, cap workers at two, require more than 22 GiB free before each stage, preserve 20 GiB, and limit incremental writes to 2 GiB. Exercise runtime integration through existing tests and fake CLIs.
