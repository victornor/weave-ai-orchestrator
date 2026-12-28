## Context

Dependabot targets main at head 3d37e8e1027c4fde0f937569272646530a971689 on PR #22. Its diff changes only the root and UI manifests and pnpm-lock.yaml. The npm registry SHA-512 for typescript@7.0.2 matches the PR. Job 124789660002 reports TS2591 for node:crypto in Telegram callbacks and missing AbortSignal and other globals in its API. The root already declares @types/node. Telegram inherits the ES2022 base with no explicit types list.

## Goals / Non-Goals

Keep both strict compiler stages green on 7.0.2. Exclude unrelated upgrades, runtime changes, CI policy edits and deployments.

## Decisions

- Match the bot's ^7.0.2 ranges and exact 7.0.2 lock resolution. Compare all added native package names, versions and integrity hashes with npm metadata and review any retained 5.x consumers before installation.
- Reproduce on current main plus the dependency delta. Check inheritance and explicitly include node in the shared Node configuration where appropriate. Keep the independent UI types list intact. Adding DOM globally would permit browser APIs on the server. Resolve residual diagnostics with narrow, behavior-preserving typing changes and retain all strictness and file coverage.
- The ticket service passes sourceBranch(t) and its local SHA to verifyPr. The bot branch cannot satisfy this binding. Recheck main and #22 before delivery, reference #22 in one managed PR and leave the original untouched. After approval, verify checks on the final head including any daemon archive commit and report the landed SHA and original PR state.

## Risks / Trade-offs

The failed build short-circuits the UI check. Run both stages after a frozen install and verify both compiler versions. Stop for scope review if a runtime or unrelated dependency change is required. Serialize heavy stages with /tmp/weave-rip-build-serial.lock, cap workers at two, require over 22 GiB free before each stage, maintain 20 GiB reserve and cap incremental writes at 2 GiB.
