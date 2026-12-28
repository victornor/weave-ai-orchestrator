## Context

Dependabot PR #32 targets main at head `22745a101610f0bcc87ed74f4e47a278f01930c8`. Its diff replaces five copies of the old action SHA with `73e46992e05b19abd31f2f3c20e0e7370d762115`. GitHub reports lint, typecheck, test-core and test-ui successful on the bot head.

## Decisions

- Resolve the upstream 6.1.1 release tag to its commit and check the action runtime and inputs against current workflow pins. Confirm the five-reference patch against current main.
- Use the managed ticket branch with a link to PR #32. The documented daemon PR opener binds to the ticket branch, and the OpenSpec landing flow needs a branch the daemon can update to archive the change. Recheck the bot PR disposition before publishing and before landing so only one update is delivered.
- Verify lint, typecheck and both test suites on the final revision. Local heavy checks use the ticket's shared lock, at most two workers, more than 22 GiB free before each stage, a 20 GiB reserve and a 2 GiB incremental write limit.

## Risks

The landing branch can advance after review. Recheck compatibility and required checks on the final revision, including the daemon's archive commit if it creates one. Record the landed commit and the disposition of the original PR.
