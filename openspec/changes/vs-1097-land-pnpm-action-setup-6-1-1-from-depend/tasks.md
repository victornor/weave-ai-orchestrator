## 1. Verify and apply the update

- [ ] 1.1 Verify PR #32's head, bot author, target, exact diff and checks. Resolve the 6.1.1 tag upstream and confirm the action's compatibility with the current workflow inputs, runners and version pins.
- [ ] 1.2 Apply the five SHA replacements on the managed branch. Verify the workflow diff matches the reviewed Dependabot patch and every action reference uses the verified upstream SHA.

## 2. Verify the candidate

- [ ] 2.1 Verify the managed candidate with lint, typecheck, core tests and UI tests. Capture the results for review and link PR #32 in the managed PR description.
