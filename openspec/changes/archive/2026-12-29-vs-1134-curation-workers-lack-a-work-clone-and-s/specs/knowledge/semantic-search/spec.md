## MODIFIED Requirements

### Requirement: Semantic search is an opt-in tool alongside keyword search

`weave_knowledge_semantic_search(query, limit?)` SHALL be registered as an agent tool and SHALL return ranked knowledge hits, each naming the file it came from, its scope and project, its section where it belongs to one, a text excerpt, and a similarity score. Keyword search SHALL remain available and unchanged.

The capability SHALL NOT participate in the per-turn injection path: the inline knowledge slice and the bootstrap digest SHALL contain exactly what they contain without this capability, and a turn that does not call the tool SHALL perform no embedding work. The one exception is a curation-originated ticket's startup readiness check, which SHALL probe the embedding model load before the curation turn starts so a broken cache, dependency or download is surfaced up front; the probe SHALL embed nothing and write no knowledge, and no other turn or daemon start-up loads the model.

#### Scenario: Calling the tool returns ranked hits

- **WHEN** an agent calls `weave_knowledge_semantic_search` with a query and a limit
- **THEN** it receives at most `limit` hits, ordered by similarity, each naming the source file and the matched text

#### Scenario: A turn that does not call it is unchanged

- **WHEN** an ordinary turn's prompt and bootstrap digest are built with the capability present but the tool uncalled
- **THEN** both are identical to the same turn without the capability, and no model is loaded and no embedding is computed

#### Scenario: A curation turn probes the model at startup without embedding

- **WHEN** a curation-originated ticket's turn reaches its startup readiness check
- **THEN** the embedding model load is probed once and its status is recorded
- **AND** no knowledge chunk is embedded, written or changed by the probe

### Requirement: The daemon degrades to keyword search when the model or extension cannot load

The model and the SQLite extension SHALL be loaded lazily, guarded. A load failure SHALL NOT prevent the daemon from starting and SHALL NOT disable keyword search; it SHALL be logged with a clear reason, and a semantic search SHALL fail with an error whose message names `weave_knowledge_search` as the way to search instead. Except for the curation-turn startup readiness probe, neither the model nor the extension SHALL be touched by daemon start-up or by a turn that does not call the tool.

A failure to load the embedding model SHALL NOT be treated as permanent: the next semantic search after a bounded cooldown SHALL retry the load, so a transient download or copy failure heals without a daemon restart. Attempts SHALL back off, never retry on every call, and a successful recovery SHALL be logged. A failure to load the SQLite extension MAY stay latched until restart, because a native module that is absent cannot appear at runtime.

#### Scenario: The model cannot be loaded now but can later

- **WHEN** the model weights are unavailable on one call (for example a failed first download) and become available before a later call
- **THEN** the first call fails with an error naming `weave_knowledge_search`, and a call after the retry cooldown loads the model and returns hits without a daemon restart

#### Scenario: A retry does not happen on every call

- **WHEN** a semantic search or curation startup probe fails to load the model and another call is made before the cooldown has elapsed
- **THEN** the second call returns the same failure without attempting the load again or downloading anything

#### Scenario: The model cannot be loaded

- **WHEN** the model weights are unavailable (no cache and no network) and an agent calls `weave_knowledge_semantic_search`
- **THEN** the daemon remains up, keyword search still works, a log line records the underlying reason, and the tool returns an error naming `weave_knowledge_search`

#### Scenario: The extension cannot be loaded

- **WHEN** the SQLite extension fails to load and an agent calls `weave_knowledge_semantic_search`
- **THEN** the daemon remains up, keyword search still works, one clear log line records the reason, and the tool returns an error naming `weave_knowledge_search`

#### Scenario: A daemon that never calls the tool never loads either

- **WHEN** the daemon starts and an ordinary turn does not call the tool
- **THEN** neither the model nor the extension is loaded

#### Scenario: A curation startup probe failure leaves keyword search working

- **WHEN** a curation turn's startup readiness check probes the embedding model and it fails to load
- **THEN** the curation turn still runs, keyword search returns its hits with an unavailable semantic status, and the failure reason is logged and recorded on the ticket
