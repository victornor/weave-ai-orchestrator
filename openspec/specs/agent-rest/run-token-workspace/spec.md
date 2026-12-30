# agent-rest/run-token-workspace Specification

## Purpose
The workspace-scoped agent REST routes (`/api/w/:ws/agent/*`) authorize a run token against the
workspace the path resolved to, accepting either the workspace's internal id or its slug while still
refusing a token from any other workspace.

## Requirements

### Requirement: Agent REST routes accept a run token for the resolved workspace by id or slug

A workspace is addressable in `/api/w/:ws/*` by its internal id or by its slug (the `id` from the
workspace directory's `workspace.yaml`). A run token MUST be authorized on
`/api/w/:ws/agent/*` whenever the workspace the token belongs to is the workspace the path
resolved to, whether the path carried its id or its slug. The token's own workspace claim and the
resolved workspace SHALL be compared by identity, not by the literal path segment.

#### Scenario: Token arrives on the slug path

- **WHEN** a run token was signed for workspace `acme` (slug `acme`, internal id `01WS...`) and a
  request reaches `/api/w/acme/agent/inbox` or `/api/w/acme/agent/tools/<tool>`
- **THEN** the request is authorized and the tool runs against that workspace

#### Scenario: Token arrives on the id path

- **WHEN** the same token is sent to `/api/w/01WS.../agent/inbox`
- **THEN** the request is authorized and the tool runs against that workspace

#### Scenario: Both identifiers are present for one workspace

- **WHEN** the token was signed for the internal id and the path names the slug, or the reverse
- **THEN** both spellings resolve to the same workspace and are accepted

### Requirement: A run token never authorizes another workspace

A run token whose workspace is a different workspace from the one the path resolved to SHALL be
refused with `403 forbidden` and the `run token belongs to another workspace` error, even when the
path names the other workspace by its slug or its id. A token must never reach a workspace's tools,
even if the two workspaces share a slug-like string with the token's owner.

#### Scenario: Token for one workspace on another workspace's slug path

- **WHEN** a token signed for workspace `acme` is sent to `/api/w/beta/agent/inbox`
- **THEN** the response is `403` with code `forbidden` and message `run token belongs to another workspace`

#### Scenario: Token for one workspace on another workspace's id path

- **WHEN** a token signed for workspace `acme` is sent to `/api/w/01BETA.../agent/tools/<tool>`
- **THEN** the response is `403` with code `forbidden` and the tool never runs

#### Scenario: Unknown workspace path

- **WHEN** the path names a workspace identifier that is not loaded
- **THEN** the response is `404` and no workspace is created or selected

### Requirement: The CLI and the server agree on the workspace identifier

The CLI's workspace resolution for a run (explicit `--workspace`, `AC_WORKSPACE`, the context
default, the nearest `workspace.yaml`, or a singleton daemon) SHALL send a value the server resolves
to the token's own workspace: the internal id or the slug. Neither side SHALL require an id a human
does not have; a slug-named workspace reached with a run token SHALL succeed for `weave agent inbox`,
`weave ticket get`, `weave worktree status` and direct `/api/w/<ws>/agent/*` calls.

#### Scenario: Slug-named workspace via the CLI

- **WHEN** the CLI resolves the workspace slug for a run in a slug-named workspace
- **THEN** `weave agent inbox`, `weave ticket get`, and `weave worktree status` succeed with the run token

#### Scenario: Id-named workspace via the CLI

- **WHEN** the CLI resolves the internal workspace id
- **THEN** the same commands succeed with the run token
