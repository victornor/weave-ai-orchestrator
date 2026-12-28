## Evidence

[Dependabot PR #37](https://github.com/victornor/weave-ai-orchestrator/pull/37) targets main at head `ac5df16fa31bedae70fb78e272308037d9f0e5f0`. Its diff replaces five action pins across two workflows. The upstream v7.2.0 tag resolves to `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`. The current PR head reports lint, typecheck, test-core and test-ui success.

## Delivery

The daemon looks up PRs by the ticket worktree branch and verifies the PR source branch at landing. PR #37 uses a Dependabot branch, so carry the equivalent pin-only diff on the managed branch and reference #37 in that PR. Refresh main and recheck #37 before applying or opening the managed PR. If main already contains all five verified pins, report that disposition without opening a second delivery. Leave PR #37 for GitHub or Dependabot to reconcile.

Compare the managed diff with the original against current main and verify lint, typecheck, test-core and test-ui on the final delivery revision, including any revision the daemon creates during landing. Record the landed commit and the observed state of PR #37. If local heavy checks are needed, serialize them with the ticket's lock and respect its worker and disk limits.
