## 1. Prepare the dependency update

- [x] 1.1 Refresh main and recheck PR #37 metadata, exact diff, upstream tag and applicable workflow pins. Confirm the change still needs delivery and applies cleanly.
- [x] 1.2 Apply the equivalent full-SHA update to the five setup-node steps on the managed branch and verify the resulting diff preserves the existing workflow inputs and jobs.

## 2. Verify and deliver

- [x] 2.1 Open the managed PR referencing #37 and verify the four CI checks on the delivery revision before requesting review. The landing phase will verify any further revision, then report the landed SHA and PR #37 disposition.
