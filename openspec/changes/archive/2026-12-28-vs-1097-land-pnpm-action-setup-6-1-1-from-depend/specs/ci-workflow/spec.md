## ADDED Requirements

### Requirement: CI and SDK publishing use the same immutable pnpm setup action pin

Every pnpm setup step in the CI and plugin SDK publishing workflows SHALL reference the same full commit SHA from the upstream `pnpm/action-setup` repository.

#### Scenario: An update changes the pnpm setup action release

- **WHEN** the action release is updated
- **THEN** every reference in both workflows resolves to the same full commit SHA for that upstream release
