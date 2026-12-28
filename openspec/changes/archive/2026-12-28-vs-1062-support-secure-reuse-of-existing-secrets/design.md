## Context

The weaver tool accepts strings and arrays. Core validateAnswerInputs requires a value and settleSecrets registers every supplied secret string before recording its name. A sentinel string could overwrite a real credential. The run engine uses the current role's secrets and prefers host environment values. Presence in that environment alone proves no grant.

## Goals / Non-Goals

Support explicit acknowledgment of an existing authorized handoff. Preserve existing plaintext entry on its current separate path. Exclude new grants, alias selection, secret discovery, changes to worker injection, approval actions and edits to live decisions.

## Decisions

- Add optional reuseSecretKeys to the weaver tool and internal answer request only. Reference VS-1015's declared input keys, never ask the caller for a secret name, scope, role or value. Keep DecisionAnswerInputs and the stored schema unchanged. Document the distinction in tool guidance.
- Reject reuse before relay dispatch or approval side effects. Enforce in core as well as at the tool boundary. Require a non-null agent identity matching conductorId(), weaver ownership, open question and a current worker ask using existing ticket-bound worker semantics. Verify reciprocal ticket assignment, non-retired asker, current role and matching workspace and project throughout. Reject stale or incomplete links.
- Resolve exact names from the persisted inputs. Check role membership before a workspace-filtered metadata lookup. Require workspace scope with null scopeId, project scope with the same project ID or role scope with the same role ID. Use encrypted store presence (store.has) without fetching a value. Reject missing or inconsistent metadata and return a uniform unavailable error without listing names or echoing payloads.
- Validate the complete selection and ordinary fields before writing. Keep selected keys separate from raw values, reject all secret entries in inputs during reuse, and merge resolved names only into the final answer map. Use the existing answer persistence and wake path. Keep checks synchronous through recording for questions, with no deferred grant or cached eligibility.

## Risks / Trade-offs

Stored presence cannot establish decryptability or guarantee future injection. Credential health, later revocation and host precedence remain the run engine's responsibility. The explicit list avoids interpreting ordinary strings as references. Rollback removes the optional request field without rewriting any stored answers.
