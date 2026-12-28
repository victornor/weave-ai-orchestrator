## ADDED Requirements

### Requirement: Packaged semantic search resolves and reuses model files

The packaged daemon SHALL resolve its configured embedding model independently of the working directory. With a writable empty cache and reachable model files it SHALL populate the daemon cache on first semantic use. A fresh process with a complete cache SHALL support semantic search offline.

#### Scenario: Project curation from a cold cache

- **WHEN** a project curator searches by paraphrase with an empty writable cache and the model available for download
- **THEN** the relevant project note ranks above unrelated material and another project's private notes are excluded

#### Scenario: Weaver search after restart

- **WHEN** the weaver searches with a complete cache from a different working directory without network access
- **THEN** the relevant note appears among ranked semantic hits and keyword search reports ready

### Requirement: Model resolution failures identify a recovery action

When model resolution fails, the semantic tool error and keyword status reason SHALL identify the affected model, the failing stage and a relevant recovery action without exposing credentials. Operator logs SHALL identify the configured cache location and retry delay.

#### Scenario: Cache cannot be written

- **WHEN** a required model file cannot be stored because the cache is unwritable
- **THEN** the semantic error identifies the cache write failure, suggests checking write access and names `weave_knowledge_search`
- **AND** keyword search returns scoped hits and an unavailable status with the actionable reason

#### Scenario: Download unavailable

- **WHEN** a required file is absent and the model host cannot be reached
- **THEN** the reason identifies the download failure and suggests checking connectivity or supplying the missing file in the cache
