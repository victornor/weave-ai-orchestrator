# Local verification for a prepared pull request

This is a default-off daemon client for an independently administered controller. There is no bundled production controller. Unselected tickets retain normal CI and recovery behavior. A selected ticket occupies its merge slot until resolved.

## Independent bootstrap

1. Freeze admissions, worker pushes, retry jobs and external writers before enrollment. Inventory open PRs, approval grants, workflow events, run provenance, required checks and review rules. Include base updates, source updates, ready transitions and branch deletion. Keep a hold if a required check needs a hosted run. Never publish substitute statuses.
2. Independently review and build the daemon from a pinned revision outside the blocked queue. Test it against disposable repositories and a fake controller first. Arrange separate authorized installation and rollback. A queued PR cannot change its own gate.
3. Isolate daemon state, configuration, Git remotes, hooks and binaries from workers. Require a dedicated daemon identity and a private state volume. Keep the controller, forge writer, signer and evidence store inaccessible to candidate processes and workers. A shared writable home or shared daemon UID is unsuitable. Verify origin fetch and push URLs match the configured repository. Require enforced no-run coverage for all mutations through completion. Disable automatic branch deletion. No activation if any of these conditions cannot be established.
4. Require the controller to verify forge restrictions allowing only its serialized writer to advance the target ref, without admin bypass, asynchronous merge or queue. All writer clients must share that fence. The daemon itself must lack base write access. Refuse service if exclusivity can be lost during a merge. A daemon mutex or head-only precondition cannot ensure this.
5. With admissions frozen, enroll each existing PR before any ready or landing attempt. Under the workspace state directory create a private `local-verification/<internal-ticket-id>/` directory. Its presence holds the ticket even when the policy is absent or invalid. Protect the directory against removal. Supply owner-managed `policy.json` with these exact fields.

| Field | Value |
| --- | --- |
| projectId, ticketId | Internal IDs |
| repo, pr | HTTPS repository URL without .git suffix and integer pull number |
| publicKey | Pinned Ed25519 public key in PEM format |
| expiresAt | UTC ISO timestamp ending in Z |
| policyDigest, environmentDigest | Lowercase SHA-256 hex of reviewed suite/policy manifest and pinned execution environment |
| suites | Nonempty list of unique suite IDs |
| checks | Complete nonempty inventory of objects with context (unique forge display name), producer (stable app or issuer ID) and allow (none, absent or infrastructure) |

## Controller v1

Serve HTTP POST /v1 at `local-verification/controller.sock` under the same state root. Authenticate the dedicated daemon by kernel peer credentials and socket permissions. Independently authorize the supplied policy against operator records. Request JSON contains op, nonce (random UUID), policy and input. Return HTTP 200 with JSON containing payload and signature, each base64. Sign the exact decoded payload bytes with Ed25519. Payload is UTF-8 JSON with requestDigest (lowercase SHA-256 hex of the exact HTTP request body) and data. Responses must fit 1 MiB and 30 seconds. Run suites asynchronously outside the landing lock.

The candidate request contains requestId (UUID), projectId, ticketId, grantId, repo, pr, headRef, headSha, headTree, baseRef, baseSha, method, integratedTree, policyDigest, environmentDigest, suites and expiresAt. Use full 40-character lowercase Git IDs. For squash or merge with the base already an ancestor, the integrated tree equals the archived head tree. Verify both identities independently.

| op | input | signed data |
| --- | --- | --- |
| controls | object with action ready, prepare or push | authorized and enforcedNoRuns both true, only after verifying effective durable controls for the entire mutation |
| dispatch | candidate request | string accepted after durable idempotent enqueue by requestId |
| proof | candidate request | object with request (exact echo), issuedAt, expiresAt (within policy lifetime), results |
| guard | candidate request | object with authorizedResume, exclusiveWriter and enforcedNoRuns true, single-use token and snapshot |
| merge | object with request, token and deadline (proof expiry) | merged commit ID from synchronous, ordinary, head-matched forge merge |
| receipt | candidate request | committed ID only for a durable matching guarded merge |

For each suite and each target (head and integrated), return exactly one result with target, suite, tree, outcome (pass required) and logDigest (SHA-256 hex). Resolve recipes from the pinned manifest. Independently fetch immutable objects and verify trees. Execute in disposable credential-free sandboxes without host mounts, controller access or unrestricted network. Capture process exit and logs outside the sandbox. Bound disk, time and memory, run one suite at a time and destroy checkouts. Never sign candidate-provided success.

The guard snapshot contains complete, reviewsSatisfied and protectionsSatisfied all true plus checks. Enumerate every page and match exact producers, contexts, head and current attempts. Each check has context, producer, required (boolean) and outcome. Success uses `success`. Only explicitly allowed optional gaps can use `absent` or `infrastructure`. The latter requires diagnostic with runId (string), url (matching forge check URL), attempt (positive integer), logDigest and infrastructureOnly true. Verify this independently against provider records. Refuse real failures, skipped, pending, unknown, mixed or incomplete evidence. Never classify from an error substring.

Require explicit operator resume. Bind the guard to the request and a short expiry. Release abandoned guards on timeout. At merge, atomically consume the guard, revalidate approvals, checks, restrictions, no-run controls, both refs, tested tree and deadline under exclusive writer control. Keep exclusion through forge confirmation. Never execute a late request. Retain the receipt even if the connection drops.

## Operation and rollback

Use the existing merge-done operation after admission and approval. The first call prepares and returns a non-retryable wait. No worker sync is needed. After operator authorization and proof availability, invoke it explicitly again. Resume never pushes. A successful response requires matching forge SHA, parentage, tree and landing containment. Cleanup is suppressed.

Keep the hold on errors. Inspect preparing, request.json and intent.json in the ticket directory and reconcile with controller records. A lost dispatch can be recovered by the controller from the exact stored request. Never repeat an uncertain merge. With intent present only receipt recovery is allowed. Investigate drift or expiry under a freeze, revoke stale controller authorizations, preserve records, obtain fresh approvals where needed and reset preparation files only after ruling out outstanding writes. Keep the directory present.

For rollback, freeze admissions and writers, drain or explicitly resolve all holds and guard leases, save records and verify actual refs. Restore a reviewed prior daemon only when ordinary hosted CI and retries are authorized again. Older builds ignore these directories. Removing a directory opts out and requires explicit owner action under the freeze.
