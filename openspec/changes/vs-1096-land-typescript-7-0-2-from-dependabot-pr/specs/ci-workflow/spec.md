## ADDED Requirements

### Requirement: Consistent compiler for workspace and UI checks
The typecheck job SHALL use the same lockfile-resolved TypeScript 7 compiler for the strict project reference build and the strict UI check, preserving the existing project and source coverage.

#### Scenario: Clean installation
- **WHEN** CI installs from the frozen lockfile and runs pnpm typecheck
- **THEN** the project build resolves Node APIs in Node packages and emits the referenced declarations
- **AND** the UI check resolves those declarations with its browser and Vite types

#### Scenario: A type error reaches CI
- **WHEN** either stage encounters a type error
- **THEN** the typecheck job fails
