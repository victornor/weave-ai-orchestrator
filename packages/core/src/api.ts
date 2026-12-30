/**
 * Core service interfaces. Server, MCP tools, CLI and tests code against these; implementations live in core/src/<module>/.
 * Every mutation writes an activity row and emits an event. Errors are OcError with a code from shared.
 */
import type * as S from '@weave-ai/shared';
import type { ForgeChangedFile, ForgeCheck, ForgePullRequest } from '@weave-ai/plugin-sdk';
import type { DiffFileStatus, DiffHunk } from '@weave-ai/render';
import type { WorkerActivityService } from './activity/index.js';
import type { IncidentsService } from './incidents/index.js';

export interface Actor { kind: 'human' | 'agent' | 'system'; id: string | null; runId?: string | null }
export interface Page<T> { items: T[]; total: number }

// ---------- tickets ----------
export interface TicketCreateInput { projectId?: string | null; kind: S.TicketKind; title: string; description?: string; /** One-line why (VS-146); shown on plan-approval cards. */ summary?: string | null; priority?: S.TicketPriority; parentId?: string | null; blockedBy?: string[]; assigneeRoleId?: string | null; autoMerge?: boolean; originKind?: string; originFingerprint?: string; /** VS-101: marks the ticket as an interactive session from the moment it is created. */ interactiveSession?: boolean; /** Overrides the project's landing branch for this ticket alone (VS-119); set only at creation. */ landingBranch?: string | null; /** Workspace catalog option this ticket's worker runs on (VS-162); omit for `models.workers`. */ workerModelId?: string | null }
/** `sort: 'finished'` orders by when a ticket reached done or cancelled, so a page of terminal tickets is the most recently finished ones rather than the most recently created. */
export interface TicketFilter { projectId?: string; status?: S.TicketStatus[]; kind?: S.TicketKind[]; roleId?: string; workerId?: string; search?: string; limit?: number; offset?: number; includeTerminal?: boolean; sort?: 'number' | 'finished'; /** `label` blanks `description` (VS-227 chat labels). */ fields?: 'label' }
export interface TransitionInput { to: S.TicketStatus; note?: string; unblock?: { owner: 'weaver' | 'human'; action: string }; blockedBy?: string[] }
export interface TicketsService {
  /** Return true if a forge poll invalidated the approval or queued grant. */
  observeMergeRefs(id: string, url: string, state: { baseRefName?: string; headRefName?: string; isCrossRepository?: boolean }): Promise<boolean>;
  prepareMergeApproval(d: S.Decision): Promise<void | (() => void)>;
  create(actor: Actor, input: TicketCreateInput, sessionId?: string): S.Ticket;
  get(id: string): S.Ticket;                      // id or identifier
  list(filter?: TicketFilter): Page<S.Ticket>;
  update(actor: Actor, id: string, patch: Partial<Pick<S.Ticket, 'title' | 'description' | 'summary' | 'priority' | 'autoMerge' | 'parentId' | 'projectId'>>): S.Ticket;
  assign(actor: Actor, id: string, roleId: string | null, workerModelId?: string | null, sessionId?: string): S.Ticket;
  /**
   * The one post-spawn write of `workerModelId`: answering a usage-limit retry card with a catalog
   * option that was on that card (VS-238). Not on HTTP, MCP, create, or assign.
   */
  setWorkerModelFromQuotaCard(actor: Actor, id: string, optionId: string): S.Ticket;
  setBlockers(actor: Actor, id: string, blockedBy: string[]): S.Ticket;
  blockers(id: string): S.Ticket[];
  children(id: string): S.Ticket[];
  checkout(actor: Actor, id: string, runId: string, agentId: string): S.Ticket;
  release(actor: Actor, id: string, runId: string, note?: string): S.Ticket;
  /** Async: the `proposed` gate shells out to the OpenSpec CLI (PLAN §12.2). */
  transition(actor: Actor, id: string, input: TransitionInput): Promise<S.Ticket>;
  /**
   * VS-338: a resolving wake starting a worker's turn returns a `blocked` ticket to the status it
   * held before the block, unless it is still waiting on an unfinished `blockedBy` ticket. Called by
   * the run engine, not by a tool or route; idempotent (returns the ticket unchanged when it is not
   * blocked) and never throws for a refused restore.
   */
  resumeIfBlocked(actor: Actor, id: string, reason: string): Promise<S.Ticket>;
  /**
   * VS-946: a retry's restore of a `blocked` ticket to the status it was blocked from. Unlike a bare
   * `transition` it never throws: a refusal is said on the ticket as a status comment naming the
   * error and the `weave_ticket_transition` repair, because a ticket blocked out of `merging` that
   * stays blocked holds no queue place. A ticket that is not blocked is left alone.
   */
  restoreForRetry(actor: Actor, id: string, note: string): Promise<void>;
  cancel(actor: Actor, id: string, reason: string): S.Ticket;
  comment(actor: Actor, id: string, body: string, kind?: S.CommentKind, sourceTrust?: S.SourceTrust, opts?: { dictated?: boolean }): S.TicketComment;
  /** Relaunch the ticket's worker (or spawn one) after a failure or a pause; blocked tickets go back to work. */
  retry(actor: Actor, id: string, note?: string): Promise<S.Ticket>;
  comments(id: string, after?: string): S.TicketComment[];
  /**
   * VS-365: the current delivery head of a ticket — the pull request's head when it has one and the
   * forge reports it, else the active worker worktree's `HEAD`, else the project clone's branch ref.
   * Null when none resolves; never throws.
   */
  deliveryHead(ticketId: string): Promise<string | null>;
  /**
   * VS-474: the head the given approval is about to land — the archive pull request's own head for an
   * archive-backfill merge card, otherwise the ticket's delivery head. The review mark records it and
   * the daemon's grant hold compares against it, so a YOLO merge can never land a head the weaver did
   * not review. Null when nothing resolves.
   */
  approvalDeliveryHead(decision: S.Decision): Promise<string | null>;
  /**
   * VS-474: under YOLO, grant a card the weaver has just marked **looked at** — called by
   * `decisions.review()` on the mark, so the grant is prompt and the invariant lives at the single
   * mark path. A plan approval and an archive-backfill merge are granted at once; an ordinary merge
   * is left to `autoMergeSweep`, which owns the CI-readiness gate. Never throws.
   */
  onReviewLooked(decisionId: string): Promise<void>;
  /**
   * VS-365 / VS-474: when the ticket has an open `merge_approval` the weaver marked **looked at** (a
   * YOLO grant is held on a head mismatch) or **looked at, with concerns**, and the head the card will
   * land differs from the head recorded at review, wake the weaver once per new head (idempotency key
   * `held-review:<decisionId>:<sha>`), naming the pull request and the old and new heads. `head`
   * defaults to the approval's own head. A concerns card with no recorded head is baselined without
   * waking; a looked card with no recorded head is left alone. Never throws; leaves every review state
   * untouched.
   */
  noteHeldReviewHead(actor: Actor, ticketId: string, head?: string | null): Promise<{ woken: boolean; decisionId?: string; headSha?: string }>;
  /** The most recent worker to have held this ticket, even after it retired — `ticket.workerId` is
   * nulled on retirement, so this is the only way to name who built a ticket that has since landed. */
  lastWorker(id: string): S.Agent | null;
  /** `opts.system` is for the daemon's own internal write of the `plan` digest, and for `putArtifactWorkProduct`'s caller writing an `artifact:`-prefixed key — never set it from a tool or route handling external input directly; every other write to `key: 'plan'` or an `artifact:`-prefixed key is refused. `opts.mirror` (VS-360) additionally mirrors an `artifact:`-prefixed write into a worker's worktree at `.weave/artifacts/<ticket identifier>/<key>` for a project that has opted in to `knowledgeRepo`, and refuses the write outright if the body looks secret-shaped. */
  putDocument(actor: Actor, id: string, key: string, body: string, opts?: { system?: boolean; mirror?: { worktreePath: string; title?: string; kind?: string } }): { documentId: string; revision: number };
  getDocument(id: string, key: string, revision?: number): { documentId: string; revision: number; body: string; createdAt: string } | null;
  /** Read one of the ticket's documents by its id (VS-224) — how a decision's document target is followed; scoped to the ticket. */
  getDocumentById(id: string, documentId: string, revision?: number): { key: string; documentId: string; revision: number; currentRevision: number; body: string; createdAt: string } | null;
  documentRevisions(id: string, key: string): Array<{ revision: number; authorKind: string; createdAt: string }>;
  /** Every document on a ticket with its current revision — the catalogue an agent reads before asking for one by key. */
  documents(id: string): Array<{ key: string; revision: number; updatedAt: string }>;
  addWorkProduct(actor: Actor, id: string, wp: { type: S.WorkProductType; url?: string; title?: string; state?: string; provider?: string; externalId?: string; isPrimary?: boolean; metadata?: Record<string, unknown> }): { id: string };
  /**
   * VS-393: opens the ticket's pull request as a draft through the project's forge adapter, against
   * the ticket's effective landing branch, and records the `pull_request` work product. Idempotent per
   * branch — an open pull request on that branch is returned unchanged. Refuses a project that is not
   * on `pr` delivery, or that has no forge which can open a pull request.
   */
  openPullRequest(actor: Actor, id: string, input: { title: string; body?: string }): Promise<{ url: string; number: number }>;
  workProducts(id: string): Array<Record<string, unknown>>;
  /** Attach a validated file from an allowlisted workspace path to a ticket (VS-502). */
  putAttachment(actor: Actor, id: string, input: { path: string; label?: string }): S.TicketAttachment;
  attachments(id: string): S.TicketAttachment[];
  attachment(id: string, attachmentId: string): S.TicketAttachment;
  /** Publishes (or, called again with the same `key`, updates) the one `type: 'artifact'` work product for that key, keyed by `externalId === key` — used only by `weave_ticket_artifact_put`, never by the general work-product tool. */
  putArtifactWorkProduct(actor: Actor, id: string, key: string, wp: { url: string; title?: string; kind?: string }): { id: string };
  /** Every published artifact across the given project's tickets (every ticket when `projectId` is
   * null), most-recently-updated first, joined with its own ticket's identifier/title — VS-270's
   * document-explorer listing. Reads `ticket_work_products`/`tickets` only; an artifact stays a ticket
   * work product, never a knowledge document. */
  artifacts(projectId: string | null): Array<{ id: string; ticketId: string; ticketIdentifier: string; ticketTitle: string; key: string; title: string | null; metadata: Record<string, unknown>; url: string | null; previewable: boolean; updatedAt: string }>;
  /** Async: archives the OpenSpec change after the merge is verified (PLAN §12.2). */
  mergeDone(actor: Actor, id: string, info: { mergeCommit?: string; method?: string }): Promise<S.Ticket>;
  /**
   * VS-770: deletes remote branches of done or cancelled tickets whose head is contained in what
   * landed (same rules as the post-merge cleanup). With `dryRun` it only lists the candidates.
   */
  pruneBranches(actor: Actor, projectId: string, opts: { dryRun: boolean }): Promise<{ dryRun: boolean; candidates: Array<{ branch: string; ticket: string; sha: string }>; deleted: string[]; kept: Array<{ branch: string; reason: string }>; failed: Array<{ branch: string; error: string }> }>;
  /** The per-project merge queue that decides which approved ticket merges now (PLAN §11.4). */
  mergeQueue: MergeQueueService;
  /** Liveness scan helper: tickets in active statuses without an action path. */
  livenessViolations(): S.Ticket[];
  /** A `proposed` change ticket or a non-`auto_merge` `in_review` ticket with no open approval gets a fresh one, raised as the daemon. Returns what it repaired. */
  repairApprovals(): Promise<Array<{ id: string; identifier: string; kind: 'plan_approval' | 'merge_approval' | 'action_approval' }>>;
  /**
   * VS-364: called at the end of a worker's turn. When the ticket is still `proposed`, re-renders the
   * plan from the worker's worktree and, if it differs from the stored `plan` document and validates,
   * publishes the new revision and raises a fresh approval exactly as the `proposing → proposed`
   * transition does. Never throws; the returned `republished`/`reason` says what it did.
   */
  republishRevisedPlan(actor: Actor, ticketId: string): Promise<{ republished: boolean; reason: string }>;
  /** Move `in_review` tickets with auto_merge on to `merging` once their delivery is ready (local-branch: immediately; pr: CI green or no CI). Returns how many advanced. */
  autoMergeSweep(): Promise<number>;
  /**
   * VS-670: the decision-centric safety net beside `autoMergeSweep`. Scans open `plan_approval`/
   * `merge_approval` decisions that carry the weaver's review and have been open past a short
   * threshold on a YOLO project, grants a `looked` card that has no other periodic grant path (a
   * plan, or an archive-backfill merge), and surfaces anything still unresolved once (a system
   * comment and a weaver wake). Returns how many it resolved or surfaced. Never throws.
   */
  staleReviewSweep(): Promise<number>;
  /**
   * VS-389/VS-570: land an archive-backfill pull request under the project's landing lock, reusing
   * the archive-then-merge machinery (rebase when stale, respect required checks). Records the
   * outcome on the ticket and never throws; `landed` says whether it merged, `closed` that the pull
   * request was closed unmerged. Repeats of a standing failure are logged, not re-commented.
   */
  landArchiveBackfill(actor: Actor, input: { ticketId: string; changeName: string; branch: string; prUrl: string }): Promise<{ landed: boolean; archivedAs?: string | null; reason?: string; closed?: boolean }>;
  /** VS-389: record that a human declined an archive-backfill merge; the pull request stays open. */
  declineArchiveBackfill(actor: Actor, input: { ticketId: string; changeName: string; branch: string; prUrl: string; text?: string | null }): void;
  nextIdentifier(): string;
  /** Async: cancel the follow-up work a merge or an `in_review` scheduled but has not run yet, and await what is already in flight. Never rejects; safe to call when idle and more than once. Drain before disposing of the workspace database. */
  stop(): Promise<void>;
}

// ---------- weaver artifacts ----------
/**
 * A weaver has no ticket to attach a published artifact to, so its artifacts live in a separate,
 * workspace-scoped store (VS-297) rather than `ticket_documents`/`ticket_work_products` — both of
 * which carry a `NOT NULL` ticket FK. Same validation and revisioning contract as
 * `TicketsService.putDocument`/`putArtifactWorkProduct`, keyed by `(workspaceId, key)` instead of a
 * ticket id. No read-back: there is no method here that returns a stored `body` to a caller other
 * than the raw-serve route itself.
 */
export interface WeaverArtifactsService {
  /** First publish under `key` returns revision 1; publishing again under the same key increments it and leaves exactly one artifact for that key. */
  put(actor: Actor, workspaceId: string, key: string, html: string, opts?: { title?: string; kind?: string }): { revision: number };
  /** `revision` omitted reads the current one. Null when the key or the named revision does not exist. */
  getRevision(workspaceId: string, key: string, revision?: number): { body: string; revision: number } | null;
  /** Metadata only (no `body`), most-recently-updated first — the workspace-level explorer listing and the in-app viewer page's own lookup. */
  list(workspaceId: string): Array<{ key: string; title: string | null; kind: string | null; revision: number; updatedAt: string }>;
  /** Every revision of one artifact, oldest first — the in-app viewer page's revision picker, mirroring `TicketsService.documentRevisions`. */
  revisions(workspaceId: string, key: string): Array<{ revision: number; authorKind: string; createdAt: string }>;
}

// ---------- plan artifacts ----------
/**
 * VS-622: a planning agent has no ticket and no workspace-write mandate, so its artifacts live in a
 * separate store keyed by `(planId, key)`. Same validation, revisioning and sandboxed serving as
 * `WeaverArtifactsService`, but scoped to one plan so two plans (or a plan and the workspace) can
 * never collide. Publishing is never a repository or ticket write. The store also remembers the
 * conversation card a publish posted, so a republish refreshes that one card rather than adding a
 * second. No read-back: no method returns a stored `body` except the raw-serve route itself.
 */
export interface PlanArtifactsService {
  /**
   * First publish under `key` returns revision 1 and `created: true` with no card yet; publishing
   * again increments the revision, leaves exactly one artifact for `(planId, key)`, and returns the
   * existing `cardMessageId` so the caller refreshes that card in place.
   */
  put(actor: Actor, planId: string, key: string, html: string, opts?: { title?: string; kind?: string }): { revision: number; cardMessageId: string | null; created: boolean };
  /** Record the conversation card posted for an artifact, so the next republish updates it rather than posting a second. */
  setCardMessage(planId: string, key: string, messageId: string): void;
  /** `revision` omitted reads the current one. Null when the key or the named revision does not exist. */
  getRevision(planId: string, key: string, revision?: number): { body: string; revision: number } | null;
  /** Metadata only (no `body`), most-recently-updated first — scoped to one plan. */
  list(planId: string): Array<{ key: string; title: string | null; kind: string | null; revision: number; updatedAt: string }>;
  /** Every revision of one artifact, oldest first — the viewer page's revision picker. */
  revisions(planId: string, key: string): Array<{ revision: number; authorKind: string; createdAt: string }>;
}

// ---------- merge queue ----------
/** One ticket's place in a project's merge queue. `position` is null for a ticket already merging. */
export interface MergeQueueEntry { ticketId: string; identifier: string; title: string; projectId: string | null; position: number | null; queuedAt: string | null; startedAt: string | null; workerId: string | null; /** The ticket's priority, and whether its position is ahead of an earlier join (VS-390). */ priority: S.TicketPriority; ahead: boolean; /** VS-391: the active merge's pull-request check state, or null when not yet observed. */ ciState: 'pending' | 'success' | 'failure' | 'none' | null; /** VS-391: when `ciState` was first observed, so the wait's duration is known. */ ciStateAt: string | null }
/** A ticket that recently left a project's queue: `landed` merged, `failed` could not, `withdrawn` left without either. */
export interface MergeQueueOutcome { ticketId: string; identifier: string; title: string; outcome: 'landed' | 'failed' | 'withdrawn'; at: string; mergeCommit: string | null }
export interface MergeQueueView { projectId: string; concurrency: number; active: MergeQueueEntry[]; waiting: MergeQueueEntry[]; recent: MergeQueueOutcome[] }
export interface MergeQueueService {
  /** How many tickets of the project may be in the active merge step at once (policy, default 1). */
  limitFor(projectId: string | null): number;
  /** The ticket's 1-based place among its project's waiting tickets, or null when it is not waiting. */
  positionOf(ticketId: string): number | null;
  /** The tickets that recently left the project's queue, most recent first, read back from activity. */
  recentOf(projectId: string, limit?: number): MergeQueueOutcome[];
  forProject(projectId: string): MergeQueueView;
  /** Async: join the queue and pump it. The join time is stamped once and never moved. */
  join(ticketId: string): Promise<void>;
  /** Async: leave the queue, give the slot back, and admit the next waiting ticket. */
  leave(ticketId: string): Promise<void>;
  /** Async: admits waiting tickets up to the limit, spawning and waking their workers. */
  pump(projectId: string | null): Promise<number>;
  /** Async: pumps every project that holds a merging ticket. */
  pumpAll(): Promise<number>;
}

// ---------- decisions ----------
export interface DecisionCreateInput { ticketId?: string | null; projectId?: string | null; kind: S.DecisionKind; owner?: S.DecisionOwner; title: string; context?: string; options?: S.Decision['options']; inputs?: S.DecisionInput[]; allowFreeText?: boolean; recommendation?: string | null; expiresInHours?: number; target?: Record<string, unknown>; correlationKey?: string; askedByAgentId?: string | null; askedInRunId?: string | null;
  /**
   * VS-389: keep the ticket attachment even when the named ticket is already terminal. Honoured only
   * for a `merge_approval` whose `target.archive` names an OpenSpec archive-backfill pull request, so
   * no other caller can attach a card to a finished ticket (VS-306).
   */
  attachToTerminal?: boolean }
export interface DecisionsService {
  workerQuestionForm(agentId: string, id: string): (Pick<S.Decision, 'id' | 'ticketId' | 'kind' | 'status' | 'title' | 'context' | 'options' | 'allowFreeText' | 'recommendation'> & { inputs: Array<Omit<S.DecisionInput, 'secretName' | 'placeholder' | 'default'>> }) | null;
  decisionState(agentId: string, id: string): Record<string, unknown> | null;
  create(actor: Actor, input: DecisionCreateInput): S.Decision;
  get(id: string): S.Decision;
  list(filter?: { status?: S.DecisionStatus[]; owner?: S.DecisionOwner; ticketId?: string; limit?: number }): S.Decision[];
  /**
   * Async: side effects drive ticket transitions and role activation. `overrideHold` +
   * `overrideReason` (VS-266) matter only when the answer would otherwise be refused for a
   * concern-held approving option — supplied on any other answer, they are accepted but ignored.
   * `relayFromMessageId` (VS-310) records the human's words from the message they were sent in; the
   * caller must be the workspace weaver, the decision must be human-owned, and the message must be an
   * inbound human message in this workspace's thread. `relayMode: 'answer'` (VS-1136) lets that
   * verified prose close a mandatory structured card as the answer without filling required inputs;
   * it requires `relayFromMessageId` and leaves `answerInputs` unset.
   */
  answer(actor: Actor, id: string, answer: { key?: string; text?: string; remember?: boolean; inputs?: S.DecisionAnswerInputs; reuseSecretKeys?: string[]; overrideHold?: boolean; overrideReason?: string; relayFromMessageId?: string; relayMode?: 'auto' | 'answer'; dictated?: boolean }): Promise<S.Decision>;
  /**
   * Asserted conductor review of a plan/merge/action card (VS-223). Actor must be the workspace
   * conductor. `reviewedHead` (VS-365) is the head the mark was made against, recorded so a held
   * `merge_approval` whose head later moves can wake the weaver once per new head; omitted or
   * unresolvable stores null. Async since VS-474: a `looked` mark releases the daemon's own YOLO
   * grant through `tickets.onReviewLooked()`, so the grant can happen on the mark.
   */
  review(actor: Actor, id: string, input: { status: 'looked' | 'concerns'; note?: string; reviewedHead?: string | null; waitingOn?: string | null }): Promise<S.Decision>;
  withdraw(actor: Actor, id: string, reason: string): S.Decision;
  /**
   * VS-806: a human dismisses an open agent-raised card (`ASKABLE_DECISION_KINDS` only) with an optional
   * reason. Recorded as `withdrawn` with the human as the answerer; the asking agent is woken with a
   * `decision_answered` wake marked `dismissed` carrying the reason, so it can re-raise or drop.
   */
  dismiss(actor: Actor, id: string, reason?: string): S.Decision;
  /** Withdraws every still-open decision scoped to this ticket (e.g. once it reaches a terminal status). Returns the count closed. */
  withdrawForTicket(actor: Actor, ticketId: string, reason: string): number;
  /**
   * VS-306 backstop: withdraws open decisions attached to a ticket that is already terminal and
   * older than `olderThanMs`, through the same closure path as a terminal transition. Never touches
   * a live ticket or an approval gate. Returns the count withdrawn.
   */
  sweepTerminalTickets(actor: Actor, olderThanMs: number): number;
  supersedeForTarget(actor: Actor, ticketId: string, correlationKey: string): number;
  /**
   * VS-625: close an open decision as `superseded` because the situation it described has been
   * overtaken — the worker it named has been put back to work — recording `reason` so the record
   * says what closed it. Distinct from `supersedeForTarget`, which the correlation-key path uses
   * when a replacement card is about to be raised and which keeps no reason of its own. Refuses a
   * decision that is not open, so an answered card is never rewritten.
   */
  supersede(actor: Actor, id: string, reason: string): S.Decision;
  /**
   * VS-625: close every open decision that describes `workerId` being stopped — its parking
   * `retry_approval` and the supervisor's `stalled-worker:<workerId>` escalation — because
   * something other than an answer has put it back to work. Returns the count closed.
   */
  supersedeWorkerStopCards(actor: Actor, workerId: string, reason: string): number;
  expireDue(): Promise<S.Decision[]>;
}

// ---------- jobs ----------
/** One item of a job's stream: a sub-step transition, an output line, or the job ending. */
export type JobStreamItem =
  | { kind: 'step'; jobId: string; step: S.JobStep; seq: number }
  | { kind: 'log'; jobId: string; line: S.JobLogLine; seq: number }
  | { kind: 'finished'; jobId: string; job: S.Job; seq: number };
export interface JobFilter { kind?: S.JobKind; entityId?: string; limit?: number }
export interface JobsService {
  get(id: string): S.Job;
  list(filter?: JobFilter): S.Job[];
  /** The job still running for an entity, if any — what stops a second one from starting. */
  running(entityId: string): S.Job | null;
  start(kind: S.JobKind, entity: { type: string; id: string }, actor: Actor): S.Job;
  step(jobId: string, stepId: string, state: S.JobStepState): void;
  line(jobId: string, stepId: string, stream: S.JobLogStream, text: string): void;
  finish(jobId: string, state: Exclude<S.JobState, 'running'>, extra?: { failedStep?: string | null; message?: string | null }): S.Job;
  onItem(handler: (item: JobStreamItem) => void): () => void;
  /** Startup: fail the jobs a previous process left running. */
  reconcile(): void;
  /** Async: write every log tail still held in memory and cancel the timers waiting to do it. Never rejects; safe to call when idle and more than once. Drain before disposing of the workspace database. */
  stop(): Promise<void>;
}

// ---------- projects / roles / agents ----------
export interface ProjectsService {
  list(): S.Project[]; get(id: string): S.Project;
  add(actor: Actor, cfg: S.ProjectConfig): Promise<S.Project>;         // clone, worktrunk config, openspec init, seed KB, scout ticket
  /** The same pipeline, answered immediately: the row exists, the job reports the rest. */
  startAdd(actor: Actor, cfg: S.ProjectConfig): { project: S.Project; jobId: string };
  /** Re-run the pipeline for a project left in `error`, reusing whatever is already on disk. */
  retryAdd(actor: Actor, id: string): { project: S.Project; jobId: string };
  update(actor: Actor, id: string, patch: Partial<S.ProjectConfig>): Promise<S.Project>;
  remove(actor: Actor, id: string): Promise<void>;
  /** `retryTransient` (VS-717, opt-in): bounded backoff on a transient fetch failure. Only the
   *  curation freshness gate can afford ~2 extra minutes on a single blocked ticket; every other
   *  caller — including `checkSync` — must fail on the first attempt. */
  fetch(id: string, opts?: { retryTransient?: boolean }): Promise<{ head: string; fastForwarded: boolean }>;   // git fetch + ff primary clone
  /** Read-only (VS-131): fetches and classifies against origin/<landingBranch> without checkout or merge. */
  checkSync(id: string): Promise<{ syncState: S.ProjectSyncState; behindBy: number | null; /** VS-964: set for `empty`, naming the next fetch. */ message?: string }>;
  reconcile(): Promise<void>;                                              // declared vs db
  /** The project's commit graph (VS-96): default branch plus every live worker/ticket branch, paged. */
  history(id: string, query?: HistoryQuery): Promise<HistoryPage>;
  /** One commit's full detail — message, parents and changed files against its first parent. */
  commit(id: string, sha: string): Promise<CommitDetail>;
  /** VS-359: flip the knowledge-repo opt-in and keep the declared config in step — used when a switch PR merges, and for a direct no-diff switch. */
  applyKnowledgeRepoSwitch(project: S.Project, enabled: boolean): Promise<void>;
  /** VS-359: whether the project's repository is public, or `null` when the forge cannot say. */
  repoInfo(id: string): Promise<{ private: boolean } | null>;
  /** VS-359: whether a not-yet-created project's repository is public, read from its URL. */
  repoInfoForUrl(url: string): Promise<{ private: boolean } | null>;
}

/** A branch the history covers: the default branch, a worker's branch, or a ticket's. */
export interface ProjectRef {
  name: string; sha: string; isDefault: boolean;
  ticketId: string | null; ticketIdentifier: string | null;
  agentId: string | null; agentName: string | null;
}
export interface HistoryCommit {
  sha: string; parents: string[]; author: string; authoredAt: string; subject: string; refs: string[];
}
export interface HistoryQuery { cursor?: string | null; limit?: number }
export interface HistoryPage { refs: ProjectRef[]; commits: HistoryCommit[]; cursor: string | null }
export interface CommitFile { path: string; previousPath: string | null; status: 'added' | 'modified' | 'deleted' | 'renamed'; additions: number; deletions: number }
export interface CommitDetail {
  sha: string; parents: string[]; author: string; email: string; authoredAt: string; committedAt: string;
  message: string; files: CommitFile[]; truncatedFiles: number; forgeUrl: string | null;
}
/** What one role spec update wrote (VS-335). */
export interface RoleUpdateResult {
  role: S.Role;
  /** The fields whose value actually changed, in patch order. */
  changedKeys: string[];
  /** True when `CHARTER.md` was the spec template's rendering and was refreshed from the new spec. */
  charterRewritten: boolean;
  /** Live workers of the role whose brief was re-rendered because `applyToRunning` was set. */
  reBriefed: number;
}
/** A spec update that may have been held for approval (VS-335): a `permission` change is not applied until the hire policy's decision is approved. */
export interface RoleUpdateRequestResult extends RoleUpdateResult {
  decisionId: string | null;
  /** False when the patch is waiting on the approval decision; the role is unchanged until then. */
  applied: boolean;
}
export interface RolesService {
  list(projectId?: string): S.Role[]; get(id: string): S.Role;
  hire(actor: Actor, spec: S.RoleSpec, opts?: { autoActivate?: boolean }): Promise<{ role: S.Role; decisionId: string | null }>;
  activate(actor: Actor, id: string): Promise<S.Role>;
  update(actor: Actor, id: string, patch: Partial<S.RoleSpec>, reason: string, opts?: { applyToRunning?: boolean }): Promise<RoleUpdateResult>;
  /**
   * The tool/route-facing write (VS-335): refuses `id`/`project` as immutable and `secrets`/`maxWorkers`
   * as owned by their own tools, and holds a patch that changes `permission` for the approval the hire
   * policy asks for instead of applying it directly.
   */
  requestUpdate(actor: Actor, id: string, patch: Partial<S.RoleSpec>, reason: string, opts?: { applyToRunning?: boolean }): Promise<RoleUpdateRequestResult>;
  updateCharter(actor: Actor, id: string, charter: string, reason: string, opts?: { applyToRunning?: boolean }): Promise<S.Role>;
  /** Replace the role's secret names (VS-92). Refused in full if any name is not registered, so a role can never list a secret its workers would silently not get. */
  setSecrets(actor: Actor, id: string, names: string[], reason: string): Promise<S.Role>;
  charter(id: string): string;
  revisions(id: string): Array<{ revision: number; author: string; reason: string | null; changedKeys: string[]; createdAt: string }>;
  rollback(actor: Actor, id: string, revision: number): Promise<S.Role>;
  pause(actor: Actor, id: string, reason: string): S.Role; resume(actor: Actor, id: string): S.Role;
  retire(actor: Actor, id: string, reason: string): Promise<{ role: S.Role; decisionId: string | null }>;
  freeSlots(id: string): number;
  concurrency(id: string): RoleConcurrency;
}
/** Project-pooled spawn headroom (VS-156). `roleMax` is the stored field, not a spawn gate; `effective` is `projectMax`. */
export interface RoleConcurrency { roleMax: number; projectMax: number; effective: number; live: number; projectLive: number; free: number }
/**
 * What happened to a message sent to a worker (VS-99): which delivery occurred, never more than one,
 * never none. `'interrupted'` (VS-254) is a human's live send on a runtime that cannot take mid-turn
 * input: the running turn was cancelled to deliver it, rather than queuing behind it.
 */
export interface WorkerMessageOutcome { delivery: 'mid_turn' | 'queued' | 'interrupted'; runId: string | null; wake: S.Wakeup | null }
/**
 * A human taking a worker's session (VS-249): the copy-ready command (or the stated reason there is
 * none) plus the id of the hold this opened, so a later `endHandover` call can be matched to it —
 * though callers address a handover by worker id, not by this id, since a worker only ever has one
 * open hold at a time.
 */
export interface HandoverStartResult { resumable: boolean; command: string | null; runtime: string; landingLine: string | null; reason: string | null }
/** What changed in the worktree and the session while a hold was open, surfaced on handback. */
export interface HandoverReconciliation {
  worktree: { headBefore: string | null; headAfter: string | null; newCommits: number; dirty: boolean; changedFiles: number };
  sessionActivityDetected: boolean;
  durationMs: number;
}
export interface HandoverEndResult { note: string; reconciliation: HandoverReconciliation }
/** VS-859: a finished worker whose home the retention sweep may reclaim, or did. */
export interface ReclaimableHome {
  workerId: string;
  name: string;
  kind: S.AgentKind;
  status: S.AgentStatus;
  ticket: string | null;
  branch: string | null;
  /** False when the home has no `work/` directory: nothing but rendered files is left to delete. */
  hasWorktree: boolean;
  /** VS-1146: bytes on disk for the home when a caller asked for sizes (the one-time cleanup command). */
  bytes?: number | null;
}
/** VS-859: a finished worker (or an unidentified directory) the sweep left alone, and why. */
export interface SkippedHome {
  workerId: string | null;
  directory: string;
  name: string | null;
  kind: S.AgentKind | null;
  status: S.AgentStatus | null;
  reason: string;
  /** What the home holds, for a human reading the first pass's output. */
  detail: string;
}
/** VS-859: the whole pass's answer, shared by the retention sweep and `weave worker prune-homes`. */
export interface ReclaimHomesResult {
  dryRun: boolean;
  /** VS-859: an explicit operator opt-in that lifts the age window for this invocation only. */
  ignoreAge: boolean;
  /** The configured `workerArchiveDays`, so a caller can say what it is bypassing. */
  windowDays: number;
  candidates: ReclaimableHome[];
  reclaimed: ReclaimableHome[];
  skipped: SkippedHome[];
  failed: Array<{ workerId: string; error: string }>;
}
/** VS-1146: one finished worker checkout whose derived build outputs were removed or are planned. */
export interface BuildOutputCleanupEntry {
  workerId: string;
  directory: string;
  name: string | null;
  status: S.AgentStatus;
  ticket: string | null;
  paths: string[];
  bytes: number;
}
export interface CleanBuildOutputsResult {
  dryRun: boolean;
  candidates: BuildOutputCleanupEntry[];
  cleaned: BuildOutputCleanupEntry[];
  failed: Array<{ workerId: string; error: string }>;
  /** Bytes freed (or, in a dry run, the bytes that would be freed). */
  bytes: number;
}
export interface PrunedArchiveEntry { directory: string; bytes: number | null; reason: 'age' | 'count' }
export interface KeptArchiveEntry { directory: string; reason: string }
export interface PruneArchivesResult {
  dryRun: boolean;
  windowDays: number;
  maxCount: number;
  pruned: PrunedArchiveEntry[];
  kept: KeptArchiveEntry[];
  /** Bytes freed (or, in a dry run, the bytes that would be freed). */
  bytes: number;
}
export interface CloneCleanupEntry { projectId: string; slug: string; clonePath: string; paths: string[]; bytes: number }
export interface CloneCleanupSkip { projectId: string; slug: string; reason: string }
export interface CleanProjectClonesResult {
  enabled: boolean;
  dryRun: boolean;
  entries: CloneCleanupEntry[];
  skipped: CloneCleanupSkip[];
  /** Bytes freed (or, in a dry run, the bytes that would be freed). */
  bytes: number;
}
/** VS-1146: the one-time `weave workspace clean-disk` result. */
export interface CleanDiskResult {
  dryRun: boolean;
  ignoreAge: boolean;
  includeClones: boolean;
  windowDays: number;
  archiveMaxCount: number;
  buildOutputs: CleanBuildOutputsResult;
  archives: PruneArchivesResult;
  homes: ReclaimHomesResult;
  clones: CleanProjectClonesResult;
  /** Bytes represented by this run (freed, or in a dry run the bytes that would be freed). */
  bytes: { buildOutputs: number; archives: number; homes: number; clones: number; total: number };
}
export interface WorkersService {
  list(filter?: { status?: S.AgentStatus[]; kinds?: S.AgentKind[]; projectId?: string; roleId?: string; includeRetired?: boolean }): S.Agent[];
  get(id: string): S.Agent;
  conductor(): S.Agent;
  ensureConductor(): Promise<S.Agent>;
  spawnForTicket(actor: Actor, ticketId: string): Promise<S.Agent>;       // brief, home, worktree, session placeholder, first wake
  spawnCurator(actor: Actor, projectId: string): Promise<S.Agent>;
  /**
   * VS-398: the plan's read-only planning agent — a disposable worktree (never the project's shared
   * clone), no ticket, no role. Returns the existing live one if the plan already has one (mirrors
   * `startInteractiveSession`'s "do not create a second agent"), provisioned immediately rather than
   * waiting for a scheduled pass.
   */
  ensurePlanner(actor: Actor, planId: string, opts?: { agentId?: string }): Promise<S.Agent>;
  /** Retires the plan's planning agent and removes its worktree. A no-op if the plan has none. */
  retirePlanner(planId: string): Promise<void>;
  /**
   * VS-495: a role's persistent session — one live `kind='session'` agent per role, no ticket, no
   * worktree until it takes one. Returns the existing session and its thread if the role already has
   * a live one (never creates a second), otherwise creates both.
   */
  ensureSession(actor: Actor, projectId: string, roleId: string, workerModelId?: string | null): Promise<{ agent: S.Agent; thread: S.ChannelThread }>;
  /**
   * VS-526: change the worker option a persistent session runs on. Validated against the effective
   * catalog exactly as a ticket's option is. Takes effect on the session's next turn; a change that
   * moves the session to a different runtime retires its current session there (see `sessions.forTurn`),
   * so the caller must have told the human the conversation will restart before calling this.
   */
  setSessionOption(actor: Actor, sessionId: string, workerModelId: string | null): Promise<S.Agent>;
  /**
   * VS-495: a persistent session takes a ticket as its own — assigning it to its own role and
   * binding `tickets.worker_id` to itself atomically (no `await` between the two writes; see the
   * implementation's comment on why), then provisioning the same worktree a spawned worker would
   * get. Never goes through `spawn()` — no second, `kind='worker'` agent is created. Refused (`wrong_status`) if the session already holds a ticket, and (`conflict`/`validation`) if the
   * given ticket already has a worker or belongs to a different role.
   */
  takeTicketForSession(actor: Actor, sessionId: string, input: TicketCreateInput | { ticketId: string }): Promise<{ agent: S.Agent; ticket: S.Ticket }>;
  /** VS-495: called when a persistent session's ticket reaches a terminal status — clears the session's ticket/worktree binding and returns it to ticketless conversation. Never retires the agent. A no-op if the given agent is not a session, or holds no ticket. */
  releaseSessionTicket(actor: Actor, sessionId: string): Promise<void>;
  /**
   * VS-477: create a fresh drafting plan for the project — its own thread and its own planner — and
   * return both, independent of any other drafting plan the project already holds.
   */
  createPlan(actor: Actor, projectId: string, opts?: { title?: string | null }): Promise<{ plan: S.Plan; agent: S.Agent }>;
  /**
   * VS-398/VS-477: resume the project's most recently created drafting plan and its live planner
   * agent, or create one (see `createPlan`) when none is drafting.
   */
  startOrResumePlan(actor: Actor, projectId: string, opts?: { title?: string | null }): Promise<{ plan: S.Plan; agent: S.Agent }>;
  /**
   * VS-477: retire every planner in the project that is not `keepPlanId`'s, has no running turn and
   * has taken no turn within `idleMs` (default `PLANNER_IDLE_RETIRE_MS`). Returns how many were
   * retired. Called when a plan tab is focused, so several drafting plans do not hold several live
   * planners. The plans and their data are untouched.
   */
  retireIdlePlanners(projectId: string, opts?: { keepPlanId?: string | null; idleMs?: number }): Promise<number>;
  /**
   * Start an interactive session (VS-101): always against a ticket, either one that already exists
   * or one created in the same action. Marks the ticket `interactiveSession` and calls the ordinary
   * `spawn` unchanged — the session's agent is that ticket's worker, nothing more.
   */
  startInteractiveSession(actor: Actor, input: { ticketId: string } | { projectId: string; roleId: string; kind: S.TicketKind; title: string; description?: string }): Promise<S.Agent>;
  /**
   * Steer a worker: records the human's words as a ticket comment first, always. When `live` is
   * asked for and the worker's runtime can take mid-turn input, attempts delivery to its executing
   * turn; otherwise (and whenever delivery fails) the message is queued as a `conductor_request`
   * wake, exactly as before VS-99. Never both, never neither.
   */
  message(actor: Actor, workerId: string, body: string, opts?: { live?: boolean; dictated?: boolean }): Promise<WorkerMessageOutcome>;
  /**
   * VS-375: when a shutdown cut this worker's turn off, its wake is preserved `queued` and the
   * dispatcher will resume it. Relaunching then is a no-op: the returned agent carries
   * `notice: 'already queued; waiting for a run slot'` and nothing is re-rendered or enqueued.
   */
  relaunch(actor: Actor, workerId: string, note: string): Promise<S.Agent & { notice?: string }>;
  /**
   * VS-636: the checkout a worker that owes one must have before its turn runs, created when absent.
   * Shared by the run engine's prepare step, `relaunch` and the supervisor's boot sweep, so a worker
   * whose provisioning was cut off by a daemon restart is repaired rather than run checkoutless.
   * Idempotent: a worktree already on disk is returned untouched, and an agent that owes no checkout
   * is returned as it is. Throws when it cannot create the worktree, so the caller can surface a
   * retryable failure rather than run without one.
   */
  ensureWorktree(agentId: string): Promise<{ path: string; branch: string; provisioned: boolean }>;
  cancel(actor: Actor, workerId: string, reason: string): Promise<S.Agent>;
  pause(actor: Actor, id: string, reason: string): S.Agent; resume(actor: Actor, id: string): S.Agent;
  retireIfLanded(actor: Actor, workerId: string): Promise<{ retired: boolean; reason?: string }>;
  /**
   * VS-859: reclaim the homes of finished workers (`retired` or `done`, past `workerArchiveDays`) whose
   * worktree is untouched and whose work has landed — through the worktree provider, keeping the
   * branch — and report every refusal. The retention pass runs it for real; `weave worker prune-homes`
   * runs the same function, dry by default. `ignoreAge` skips only the `workerArchiveDays` cutoff
   * (an explicit operator opt-in for a one-off backlog reclaim); it never relaxes a safety gate. The
   * retention pass always passes false. `now` is a test seam for the cutoff only.
   */
  reclaimFinishedHomes(actor: Actor, opts: { dryRun: boolean; now?: number; ignoreAge?: boolean; measureSizes?: boolean }): Promise<ReclaimHomesResult>;
  /**
   * VS-1146: remove git-ignored derived build outputs from finished (`done`/`retired`) worker and
   * planner checkouts, never touching tracked or untracked non-ignored work. Safe for unlanded copies.
   */
  cleanFinishedBuildOutputs(actor: Actor, opts: { dryRun: boolean }): Promise<CleanBuildOutputsResult>;
  /** VS-1146: the one-time backlog cleanup — build outputs, archive retention, landed homes and (opt-in) project clones. */
  cleanDisk(actor: Actor, opts: { dryRun: boolean; ignoreAge?: boolean; includeClones?: boolean }): Promise<CleanDiskResult>;
  /**
   * VS-955: the last retained-copy scan — every `workers/` checkout kept because its work has not
   * landed, with size, class, age and reasons. Read from the stored scan; never walks the disk.
   */
  retainedCopies(): S.RetainedCopiesReport;
  /** VS-955: scan now and resolve with the fresh report. A call while one runs joins it. Changes nothing on disk. */
  scanRetainedCopies(): Promise<S.RetainedCopiesReport>;
  /** VS-955: start a scan in the background; false when one is already running. Never throws. */
  startRetainedScan(): boolean;
  /**
   * VS-955: raise `discard_approval` cards for these retained copies — one per copy holding unpushed
   * or copy-only commits, one shared card for the rest. Removes nothing.
   */
  offerRetainedReclaim(actor: Actor, directories: string[]): Promise<S.RetainedReclaimOffer>;
  /**
   * VS-955: carry out an approved reclaim card: re-read each copy, refuse any that changed since the
   * card, and remove the rest (checkout and home; the branch is kept). Only the decision answer path calls it.
   */
  reclaimRetained(actor: Actor, decision: S.Decision): Promise<{ reclaimed: Array<{ directory: string; bytes: number | null }>; refused: Array<{ directory: string; reason: string }> }>;
  /** Whether this agent's next turn would resume its existing session rather than start a fresh one. */
  sessionResumable(id: string): boolean;
  brief(workerId: string): string;
  resetSession(actor: Actor, id: string, reason: string): Promise<void>;
  /** Start an out-of-band compaction of the agent's session; resolves once the compacting mark is set, not when it finishes. */
  compactSession(actor: Actor, id: string): Promise<{ started: boolean; runtime: string }>;
  /**
   * The resume command a worker would offer right now, without taking it (VS-249): read-only, safe
   * to call on every render of a worker or a decision raised for one. `startHandover` calls this
   * same builder and refuses the mutation when it reports `resumable: false`.
   */
  handoverCommand(id: string): HandoverStartResult;
  /**
   * Take a worker's session for a human's own terminal (VS-249): refuses a worker with a turn
   * currently executing, or one already held. Pauses the worker with `HANDOVER_PAUSE_CODE` and opens
   * an `agent_handovers` row snapshotting the worktree and session, excluding it from dispatch until
   * `endHandover` (or the supervisor's own abandonment sweep) closes the hold.
   */
  startHandover(actor: Actor, workerId: string): Promise<HandoverStartResult>;
  /**
   * Give a held session back: refuses an empty note, reconciles the worktree and session against the
   * snapshot `startHandover` took, posts that reconciliation and the note as a ticket comment, and
   * resumes ordinary dispatch. Distinct from `resume` on purpose — `resume` refuses a worker with an
   * open hold, per `run-recovery/paused-worker-visibility`.
   */
  endHandover(actor: Actor, workerId: string, note: string): Promise<HandoverEndResult>;
}

// ---------- wake / runs ----------
export interface EnqueueInput { source: S.WakeSource; reason: string; payload?: Record<string, unknown>; idempotencyKey?: string; notBefore?: string; requestedBy?: Actor }
/** VS-317: a worker asking to be woken later, through `weave_schedule_wakeup`. */
export interface ScheduleSelfWakeInput { reason: string; delayMs: number; requestedBy?: Actor }
export interface WakeService {
  enqueue(agentId: string, input: EnqueueInput): S.Wakeup;
  /**
   * Record a worker's own scheduled wakeup for its next turn (VS-317): bounded delay, one pending
   * self-wake per worker (a new one replaces the old), a stable idempotency key. Always the given
   * agent, never another.
   */
  scheduleSelfWake(agentId: string, input: ScheduleSelfWakeInput): S.Wakeup;
  /** A worker's outstanding queued self-wake, if it has one — for the status views and the supervisor. */
  pendingSelfWake(agentId: string): S.Wakeup | null;
  listForAgent(agentId: string, status?: S.WakeStatus[]): S.Wakeup[];
  cancelForAgent(agentId: string, reason: string): number;
}
/** The runs list's ordering key (VS-410): recency (the default), or one of the run's own measures. */
export type RunsSort = S.RunSortKey;
export type RunsSortDir = S.RunSortDir;
export interface RunsService {
  list(filter?: { agentId?: string; ticketId?: string; status?: S.RunStatus[]; sort?: RunsSort; dir?: RunsSortDir; limit?: number; offset?: number }): Page<S.Run>;
  get(id: string): S.Run;
  events(id: string, afterSeq?: number, limit?: number): S.RunEvent[];
  /** VS-595: the partial output a live run has shown so far; empty once the run has finished. */
  live(id: string): S.RunLiveSnapshot;
  /** The last `limit` events of a run, in ascending sequence order — the tail `events()` cannot page to. */
  tail(id: string, limit?: number): S.RunEvent[];
  /** Only the run's `run.phase.timing` events, in order. At most one per `RUN_PHASES` entry, wherever they fall in the run. */
  phaseTimings(id: string): S.RunEvent[];
  /**
   * What a set of runs did, counted off `run_events` (VS-74): one aggregate for the whole set, so a
   * surface can label a page of history without loading a transcript. `ids` names runs outright;
   * `agentId` with `since` adds every run that agent has taken in a window, which is how a surface
   * learns about a turn that left no trace of itself anywhere else. Ids that name no run in this
   * workspace are omitted. Oldest first; `limit` keeps the newest.
   */
  traces(filter: { ids?: readonly string[]; agentId?: string; since?: string; limit?: number }): S.RunTrace[];
  /**
   * `cause` (VS-254) distinguishes why an `'interrupt'` was sent, purely for `finalize()`'s
   * `errorCode`: `'message'` is a human's live message on a runtime that cannot take mid-turn input;
   * omitted is everything else (daemon shutdown, `/runs/:id/cancel`), exactly as before this cause
   * existed.
   */
  cancel(actor: Actor, id: string, mode?: 'interrupt' | 'kill', cause?: 'message'): Promise<void>;
  onEvent(handler: (runId: string, ev: S.RunEvent) => void): () => void;
}
/**
 * `stop(timeoutMs)` (VS-262): with no argument, waits unboundedly for in-flight runs to drain
 * (today's behavior). With a `timeoutMs`, races the drain against it and returns whether it actually
 * drained in time — `false` means the timeout won and runs may still be in flight.
 */
export interface Dispatcher {
  tick(): Promise<void>;
  start(): void;
  stop(timeoutMs?: number): Promise<boolean>;
  running(): number;
  /**
   * VS-339: record, synchronously, that the daemon is shutting down or draining, before any await and
   * before any child process can be signalled. `finalize()` reads the mark so a turn cut off by the
   * shutdown is classified `interrupted` regardless of its exit code or runtime-reported error.
   * `start()` clears it again, so an `undrain` does not leave the workspace marked shut down.
   */
  beginShutdown(reason: string): void;
}
/** `running()` is the daemon's own health check: is the tick timer installed (VS-76)? */
/** PLAN §7.5; `health()` is VS-952's self-report for `/api/health`, read from the tick's own clock. */
export interface Supervisor { tick(): Promise<void>; start(): void; stop(): void; running(): boolean; health(): S.SupervisorHealth }

// ---------- knowledge / specs ----------
/**
 * VS-358: an opted-in project's worktree to also mirror this write into, alongside the workspace
 * copy. Each method computes what to mirror itself — `note()` derives it from the worktree's own
 * current file plus its own new entry, never from the workspace body, which may already carry
 * another ticket's or the weaver's unmerged edit; `replace`/`putDoc` reuse their own already-computed
 * final body, which was never derived from ambient workspace state in the first place.
 */
export interface KnowledgeMirror { worktreePath: string; projectSlug: string }
export interface KnowledgeService {
  get(scope: S.KnowledgeScope, projectId?: string | null): { path: string; body: string; tokenEstimate: number; budgetTokens: number; lastCuratedAt: string | null; curationPending: boolean; revision: number };
  note(actor: Actor, scope: S.KnowledgeScope, section: string, text: string, projectId?: string | null, doc?: string, mirror?: KnowledgeMirror): { remainingTokens: number; revision: number };
  /** VS-492: `supersedes` names the existing claims this replacement corrects; each must match an entry. */
  replace(actor: Actor, scope: S.KnowledgeScope, body: string, reason: S.KnowledgeRevisionReason, projectId?: string | null, removed?: string[], mirror?: KnowledgeMirror, supersedes?: string[]): { revision: number; superseded: string[] };
  revisions(scope: S.KnowledgeScope, projectId?: string | null): Array<{ revision: number; authorKind: string; reason: string; createdAt: string; ticketId: string | null; ticketIdentifier: string | null; superseded: string[] }>;
  revert(actor: Actor, scope: S.KnowledgeScope, revision: number, projectId?: string | null): { revision: number };
  lint(): Array<{ path: string; scope: string; projectId: string | null; tokenEstimate: number; budgetTokens: number; pct: number; lastCuratedAt: string | null; curationPending: boolean }>;
  requestCuration(actor: Actor, scope: S.KnowledgeScope, projectId?: string | null, opts?: { force?: boolean }): Promise<{ ticketId?: string; wakeId?: string }>;
  /** VS-757: a curation ticket ended `done`; the scope counts as curated even though nothing was written. */
  markCurated(scope: S.KnowledgeScope, projectId?: string | null): void;
  search(query: string, projectId?: string | null, limit?: number): Array<{ kind: string; projectId: string | null; ref: string; title: string; snippet: string }>;
  /**
   * VS-493: the opt-in semantic fallback over the caller's visible knowledge. Scoped exactly like
   * `search()`: a worker's own project plus shared knowledge; the weaver reaches everything. It is
   * async because it may lazily load the local model and the `sqlite-vec` extension on first use.
   */
  semanticSearch(query: string, projectId?: string | null, limit?: number): Promise<SemanticSearchHit[]>;
  /** VS-493: idempotent backfill of the derived embedding index over the caller's visible tree. */
  backfillEmbeddings(projectId?: string | null): Promise<EmbeddingBackfillReport>;
  /** VS-892: whether semantic search can answer here, readable without loading the model. */
  semanticStatus(): EmbeddingStatus;
  /** VS-1134: probe the guarded embedder load (and extension) without embedding or writing knowledge. */
  probeSemantic(): Promise<EmbeddingProbeStatus>;
  reindex(): void;
  /** Recompute every row's stored token count from the file on disk, without reindex's revisions/links. */
  recountSizes(): void;
  bootstrapDigest(agentId: string): { text: string; tokens: number; truncated: boolean; parts: KnowledgeBootstrapPart[] };
  appendDecision(decision: S.Decision): void;
  /** Linked documents (PLAN §13): topic pages under a scope that link to each other with [[slug]]. */
  listDocs(filter?: { scope?: S.KnowledgeScope; projectId?: string | null }): KnowledgeDocSummary[];
  getDoc(scope: S.KnowledgeScope, slug: string, projectId?: string | null): KnowledgeDocDetail;
  /** `folder` places a *new* document; it is ignored when `slug` already resolves somewhere (VS-265). */
  putDoc(actor: Actor, scope: S.KnowledgeScope, slug: string, body: string, projectId?: string | null, reason?: S.KnowledgeRevisionReason, folder?: string | null, mirror?: KnowledgeMirror): KnowledgeDocWriteResult;
  deleteDoc(actor: Actor, scope: S.KnowledgeScope, slug: string, projectId?: string | null): void;
  /** Move an existing document to a different folder (or the scope root when `folder` is omitted). No link changes: addressing is by slug, never by path (VS-265). */
  moveDoc(actor: Actor, scope: S.KnowledgeScope, slug: string, projectId: string | null | undefined, folder: string | null | undefined): { path: string };
  /** Dated archive files a scope has accumulated (deletions, curation), most recent first. Never indexed or linkable (VS-265). */
  listArchive(scope: S.KnowledgeScope, projectId?: string | null): Array<{ path: string; date: string }>;
  getArchive(scope: S.KnowledgeScope, projectId: string | null | undefined, path: string): { path: string; body: string };
  graph(projectId?: string | null): KnowledgeGraph;
  /** The knowledge network's health (VS-102): derived on read, no new table. `projectId` omitted means the whole workspace. */
  health(projectId?: string | null): KnowledgeHealth;
  /**
   * VS-492: a bounded, read-only sweep comparing existing entries within a scope with each other,
   * reporting likely-duplicate pairs. It never edits, merges or deletes anything.
   */
  duplicates(filter?: { scope?: S.KnowledgeScope; projectId?: string | null }): KnowledgeDuplicateReport;
}
/** VS-493: one semantic-search hit (a chunk) and the idempotent backfill report. */
import type { SemanticHit as SemanticSearchHit, EmbeddingBackfillReport, EmbeddingStatus, EmbeddingProbeStatus } from './knowledge/embeddings.js';
export type { SemanticHit as SemanticSearchHit, EmbeddingBackfillReport, EmbeddingStatus, EmbeddingProbeStatus } from './knowledge/embeddings.js';
export interface KnowledgeDuplicateEntry {
  path: string; scope: S.KnowledgeScope; projectId: string | null; slug: string | null;
  section: string; text: string; line: string;
}
export interface KnowledgeDuplicatePair { score: number; a: KnowledgeDuplicateEntry; b: KnowledgeDuplicateEntry }
export interface KnowledgeDuplicateReport { pairs: KnowledgeDuplicatePair[]; scanned: number; capped: boolean }
export interface KnowledgeHealth {
  hubs: Array<{ path: string; scope: S.KnowledgeScope; projectId: string | null; projectSlug: string | null; tokenEstimate: number; budgetTokens: number; pct: number; nearBudget: boolean; curationPending: boolean; lastCuratedAt: string | null }>;
  orphans: KnowledgeDocSummary[];
  stale: KnowledgeDocSummary[];
  /** VS-492: documents no run has read within the configured never-read window. */
  neverRead: KnowledgeDocSummary[];
  unresolvedLinks: Array<{ fromPath: string; fromTitle: string; toSlug: string }>;
}
export interface KnowledgeDocSummary {
  path: string; scope: S.KnowledgeScope; projectId: string | null; projectSlug: string | null; slug: string;
  /** The folder segment of `path`, or `null` when the document sits flat under `docs/` (VS-265). */
  folder: string | null;
  title: string; summary: string;
  tokenEstimate: number; budgetTokens: number; links: number; backlinks: number; updatedAt: string;
}
export interface KnowledgeDocDetail extends KnowledgeDocSummary {
  body: string; revision: number;
  linksTo: Array<{ slug: string; path: string | null; title: string | null }>;
  linkedFrom: Array<{ path: string; slug: string | null; title: string | null }>;
}
export interface KnowledgeDocWriteResult { path: string; revision: number; tokenEstimate: number; budgetTokens: number; unresolvedLinks: string[]; backlinks: number; orphan: boolean }
export interface KnowledgeGraph {
  nodes: Array<{ id: string; kind: 'hub' | 'doc'; scope: S.KnowledgeScope; projectId: string | null; projectSlug: string | null; slug: string | null; title: string; tokens: number; updatedAt: string }>;
  edges: Array<{ from: string; to: string }>;
}

// ---------- knowledge context accounting (VS-110) ----------
/** One hub chunk rendered into a bootstrap digest, measured at the point it was built — never the file's stored `tokenEstimate`. */
export interface KnowledgeBootstrapPart { scope: S.KnowledgeScope; projectId: string | null; tokens: number }
/** A knowledge read returned during a run: an explicit hub read (`slug` null) or a document read by slug. */
export interface KnowledgeReadEvent {
  runId: string; agentId: string; ticketId: string | null;
  scope: S.KnowledgeScope; projectId: string | null; slug: string | null; tokens: number;
}
/** A run's or a ticket's knowledge context: hub tokens, document tokens, and which documents were touched. */
export interface KnowledgeContextUsage {
  hubTokens: number; documentTokens: number; totalTokens: number;
  documents: Array<{ scope: S.KnowledgeScope; projectId: string | null; slug: string | null; tokens: number }>;
}
/**
 * A knowledge-usage query. `since` (VS-492) is an explicit ISO lower bound that overrides `window`
 * for callers that need a day count the fixed `USAGE_WINDOWS` vocabulary cannot express — the
 * never-read curation trigger and health measure use it with the configured window.
 */
export interface KnowledgeUsageQuery { projectId?: string | null; window?: S.UsageWindow; since?: string }
export interface KnowledgeDocumentUsage { scope: S.KnowledgeScope; projectId: string | null; slug: string; title: string | null; reads: number; tokens: number }
export interface KnowledgeDocumentRef { scope: S.KnowledgeScope; projectId: string | null; slug: string; title: string | null; tokenEstimate: number }
/**
 * Records what a run's turn actually consumed from the knowledge base — separate from `UsageService`,
 * which tracks billed model tokens. Measures only; nothing here throttles, caps or refuses a run.
 */
export interface KnowledgeUsageService {
  recordBootstrap(runId: string, agentId: string, ticketId: string | null, parts: KnowledgeBootstrapPart[]): void;
  recordRead(evt: KnowledgeReadEvent): void;
  forRun(runId: string): KnowledgeContextUsage;
  /** Sums the ticket's own runs plus its subtree, matching `UsageService.ticket()`'s subtree semantics. */
  forTicket(ticketId: string): KnowledgeContextUsage;
  summary(query: KnowledgeUsageQuery): { averageTokensPerRun: number; runs: number };
  topDocuments(query: KnowledgeUsageQuery, limit?: number): KnowledgeDocumentUsage[];
  neverRead(query: KnowledgeUsageQuery): KnowledgeDocumentRef[];
}
/** An active change touching a capability, as the capability lists show it. */
export interface PendingChange { changeName: string; ticketId: string | null; ticketIdentifier: string | null; deltaKind: string }
/** What an active change is about to do to one requirement, shown inline on the requirement (PLAN §12.5). */
export interface RequirementDelta { kind: 'ADDED' | 'MODIFIED' | 'REMOVED' | 'RENAMED'; changeName: string; ticketIdentifier: string | null; state: 'pending' }
/**
 * A capability's requirement as the spec index holds it, with the pending delta of the active change that
 * is about to touch it. A requirement an active change only adds has no scenarios on the default branch
 * yet, so its text and scenarios come from the delta spec.
 */
export interface CapabilityRequirement { name: string; text: string; scenarios: unknown[]; delta: RequirementDelta | null }
/** One indexed OpenSpec change, parsed for its clients: the raw folder lives in `artifacts_json`. */
export interface SpecChangeSummary {
  id: string; changeName: string; state: 'active' | 'archived'; ticketId: string | null; ticketIdentifier: string | null;
  archivedAs: string | null; archivedAt: string | null; createdAt: string | null; updatedAt: string;
  capabilities: Array<{ capability: string; deltaKind: string }>; taskProgress: { done: number; total: number };
}
export interface SpecChangeDetail extends SpecChangeSummary {
  proposal: string | null; design: string | null; tasks: Array<{ text: string; done: boolean }>;
  deltas: Array<{ capability: string; kind: 'added' | 'modified' | 'removed' | 'renamed'; body: string }>;
}
export interface SpecsService {
  index(projectId: string): Promise<{ capabilities: number; changes: number }>;
  listCapabilities(projectId: string): Array<{ id: string; capability: string; title: string | null; requirementCount: number; lastArchivedChange: string | null; pendingChanges: PendingChange[]; updatedAt: string }>;
  getCapability(projectId: string, capability: string): { id: string; capability: string; title: string | null; body: string; requirements: CapabilityRequirement[]; pending: PendingChange[]; history: Array<{ changeName: string; ticketId: string | null; ticketIdentifier: string | null; state: string; archivedAs: string | null; archivedAt: string | null }> };
  listChanges(projectId: string, state?: 'active' | 'archived'): SpecChangeSummary[];
  getChange(projectId: string, changeName: string): SpecChangeDetail;
  graph(projectId: string): { nodes: Array<{ id: string; kind: 'capability' | 'change' | 'ticket'; label: string; status?: string }>; edges: Array<{ from: string; to: string; kind: 'touches' | 'belongs_to' }> };
  search(query: string, projectId?: string | null): Array<{ kind: string; projectId: string; ref: string; title: string; snippet: string }>;
}
export interface OpenSpecStatus { enabled: boolean; changeName: string; planningComplete: boolean; artifacts: Array<{ id: string; status: string }>; tasks: { total: number; complete: number } | null; applyState: 'blocked' | 'ready' | 'all_done' | null; validation: { ok: boolean; issues: Array<{ level: string; message: string; path?: string }> } | null; archived: boolean }
export interface OpenSpecService {
  statusFor(ticketId: string): Promise<OpenSpecStatus>;
  validateForProposed(ticketId: string): Promise<{ ok: true; plan: string } | { ok: false; issues: Array<{ level: string; message: string; path?: string }> }>;
  /**
   * `pendingPrUrl` is set instead of `archivedAs` when a backfill opened a pull request that has not
   * merged yet (VS-327): the spec is not on the landing branch until it does. VS-389 adds the change
   * name, branch and pull request number so the caller can raise a merge card for that pull request.
   */
  archiveAfterMerge(ticketId: string): Promise<{ archivedAs: string | null; skipped: string | null; changeName?: string; branch?: string; pendingPrUrl?: string; pendingPrNumber?: number }>;
  version(projectId: string): Promise<string | null>;
}

// ---------- usage ----------
export interface UsageQuery { scope: string; window: S.UsageWindow; grain?: S.UsageGrain; start?: string; end?: string }
export interface UsageSeriesPoint { bucket: string; tokensIn: number; tokensOut: number; tokensCached: number; runs: number; durationMs: number; costCents: number; costReportedCents: number }
export interface UsageService {
  series(q: UsageQuery): { range: S.UsageRange; points: UsageSeriesPoint[]; total: UsageSeriesPoint; previous: UsageSeriesPoint; costReportedShare: number; billingMix: S.UsageBillingMix };
  top(q: UsageQuery & { by: 'model' | 'ticket' | 'role' | 'worker' | 'project' }): Array<UsageSeriesPoint & { key: string; label: string }>;
  ticket(ticketId: string): { total: UsageSeriesPoint; subtree: UsageSeriesPoint; turns: Array<UsageSeriesPoint & { runId: string; agentId: string; model: string | null; occurredAt: string }> };
  models(q: UsageQuery): Array<{ model: string; provider: string | null } & UsageSeriesPoint>;
}

/**
 * The workspace's two model settings (VS-77, ADR 0011; VS-284): the whole of model selection.
 * `reconcile` is called once per workspace at startup and raises the card a mixed-runtime
 * migration left owing.
 */
export interface ModelsService {
  /** Effective settings plus each control's source: the workspace's own value, else a filled daemon overlay, else the schema default (VS-284, VS-356). */
  get(): S.WorkspaceModelsView;
  /** Each control is independent (VS-356): omitted keeps the stored value, `null` clears it to inherit, a value overrides. `workerOptions` `null`/`[]` clears the catalog. Always writes what was asked (VS-284: nothing can refuse it on the daemon's account). */
  set(actor: Actor, next: S.WorkspaceModelsPut | S.EffectiveModels): Promise<S.WorkspaceModelsView>;
  reconcile(): void;
  /** Answer the migration's question: write the workers runtime and close the matter for good. */
  settleWorkersRuntime(actor: Actor, runtime: string): Promise<S.EffectiveModels>;
}

/** The current runtime account snapshots (PLAN §16.2): billing mode and plan limit windows per runtime. */
export interface AccountsService {
  list(): S.RuntimeAccount[];
  get(runtimeId: string): S.RuntimeAccount | null;
  /** Re-probe the given runtimes (default: every runtime this workspace uses) and replace their snapshots. */
  refresh(runtimeIds?: string[]): Promise<S.RuntimeAccount[]>;
  /**
   * A human's own re-probe (VS-84), rate limited per runtime to one every `MANUAL_SYNC_INTERVAL_MS`.
   * Returns the current snapshot of every runtime asked about, plus what was probed, what was
   * refused as too recent, and what failed — a manual sync never hides a failed probe the way the
   * poll does.
   */
  sync(runtimeIds?: string[]): Promise<S.AccountSync>;

  // ---- credential state (VS-75). Never returns a token; `RuntimeCredential` has nowhere to put one.
  /** The credential state of every runtime this workspace has recorded one for. */
  credentials(): S.RuntimeCredential[];
  /** One runtime's credential state, refreshed from the credential file itself (no CLI is spawned). */
  credential(runtimeId: string): S.RuntimeCredential;
  /** The runtimes currently gated: no turn may be started for an agent on any of them. */
  gatedRuntimes(): string[];
  /** Record that a turn on this runtime could not authenticate, and raise the gate. */
  noteAuthFailure(runtimeId: string, detail: string | null): S.RuntimeCredential;
  /** VS-769: whether the credential differs from the one that failed, i.e. someone logged in since. Claude requires a known expiry on both sides. */
  loginChangedSinceFailure(runtimeId: string): boolean;
  /** Record that a turn or a probe on this runtime worked, and clear the gate. */
  noteVerified(runtimeId: string): S.RuntimeCredential;
}

// ---------- channels / threads ----------
export interface ThreadsService {
  bindOrGet(channelKind: string, externalThreadId: string, externalUserId: string | null, humanLabel?: string): S.ChannelThread;
  /** VS-398: a fresh `web`-kind thread owned by a given (non-weaver) agent — a planning agent's own plan conversation. Always creates; never bound to an external thread id, never primary. */
  createOwned(agentId: string, opts?: { humanLabel?: string }): S.ChannelThread;
  get(id: string): S.ChannelThread;
  list(filter?: { channelKind?: string; agentId?: string; ticketId?: string }): S.ChannelThread[];
  bindTicket(actor: Actor, threadId: string, ticketId: string | null): S.ChannelThread;
  /** `attachments` bytes are already validated (type/size) by the caller; `inbound` only stores and links them. Rejected with `validation` if the thread is ticket-bound (VS-133 — out of scope there). */
  inbound(actor: Actor, threadId: string, body: string, opts?: { externalMessageId?: string; parts?: unknown[]; projectId?: string | null; blockId?: string | null; replyToMessageId?: string | null; idempotencyKey?: string; dictated?: boolean; attachments?: Array<{ filename: string; mediaType: S.AttachmentMediaType; bytes: Buffer }> }): Promise<S.ThreadMessage>;  // stores + wakes; a repeated idempotencyKey on this thread returns the existing message
  /**
   * `attachments` (VS-273 — the weaver's reply path only) are already resolved and size-checked by the caller via `resolveOutboundAttachments`; `outbound` only stores and links them, the same posture `inbound` takes for its own attachments.
   *
   * `replyToMessageId` (VS-449) is honoured exactly when present — `null` means no target. When it is omitted, `defaultReplyToMessageIds` are the turn's waking human messages: the reply is linked to each one that exists in this thread and that no earlier reply of the same `runId` has linked. `replyToMessageId` ends up the newest of them, so `replyToExcerpt` quotes it.
   */
  restartSummary(actor: Actor, threadId: string, bootAt: string): S.ThreadMessage | null;
  outbound(actor: Actor, threadId: string, body: string, opts?: { restartBootAt?: string; parts?: unknown[]; runId?: string | null; replyToMessageId?: string | null; defaultReplyToMessageIds?: string[]; employeeProposal?: S.EmployeeTicketProposal; asDocuments?: boolean; attachments?: Array<{ filename: string; mediaType: string; bytes: Buffer }> }): Promise<S.ThreadMessage>;
  /** VS-596: true when this run has already written an outbound message to the thread — the engine's guard against posting a session's final text twice. */
  hasOutboundForRun(threadId: string, runId: string): boolean;
  /**
   * VS-622: replace one message's parts with a plan-artifact card, so a republished artifact refreshes
   * its single card in place instead of appending a second. Deliberately narrow — only an array of
   * `type: 'card'` parts whose ref is `plan-artifact` is accepted, and the message's text is never
   * touched — so it cannot become a general message editor. `not_found` for an unknown message.
   */
  setMessageParts(messageId: string, parts: unknown[]): boolean;
  /** `after` pages forward (VS-714) — ascending, strictly newer than the cursor — for extending an anchored window toward the live tail; mutually exclusive with `before`, enforced by the route. */
  messages(threadId: string, opts?: { before?: string; after?: string; limit?: number }): S.ThreadMessage[];
  /** `not_found` when the message does not exist, or exists but under a different thread — the same response either way. Full stored body, regardless of whether the wake payload that referenced it was truncated (VS-242). */
  message(threadId: string, messageId: string): S.ThreadMessage;
  /** `not_found` when the attachment does not exist, or exists but under a different thread — the same response either way, so a thread id cannot be used to probe for one that belongs elsewhere. */
  attachment(threadId: string, attachmentId: string): { attachment: S.Attachment; bytes: Buffer };
  /** Full-text search over every message stored in this thread, not only a page a client has loaded. Newest first. Scoped exactly like `messages()` — a thread id outside the caller's workspace throws the same `not_found` (VS-320). */
  search(threadId: string, query: string, opts?: { limit?: number }): S.ThreadSearchResult[];
  /** A bounded window of messages centered on `messageId` (itself included), oldest-first — for jumping to a message outside the currently loaded page without a new pagination direction on `messages()`. `not_found` if the message does not exist in this thread (VS-320). */
  around(threadId: string, messageId: string, opts?: { before?: number; after?: number }): S.ThreadMessage[];
  primaryThread(): S.ChannelThread | null;
  /** VS-1135: resolve the human-visible thread a weaver send without `threadId` should use — first a valid weaver-owned candidate, otherwise the primary human thread (created when absent). */
  resolveHumanSendTarget(agentId: string, candidateThreadIds: string[]): { thread: S.ChannelThread; source: 'wake' | 'primary' };
  notifyHuman(actor: Actor, message: { text: string; parts?: unknown[]; attachments?: Array<{ filename: string; mediaType: string; bytes: Buffer }> }): Promise<S.ThreadMessage>;   // primary thread + web
}

// ---------- auth ----------
export interface AuthService {
  hasOperator(): boolean;
  setPassword(username: string, password: string): Promise<void>;
  login(input: { username: string; password: string; totp?: string; kind: S.AuthSessionKind; deviceName?: string; ip?: string; userAgent?: string }): Promise<{ token: string; sessionId: string; expiresAt: string } | { totpRequired: true }>;
  /** Slides the session's expiry forward; `expiresAt` is the new one, for re-issuing the web cookie. */
  verify(token: string): { sessionId: string; operatorId: string; kind: S.AuthSessionKind; expiresAt: string } | null;
  logout(sessionId: string): void;
  sessions(): Array<{ id: string; kind: string; deviceName: string | null; createdAt: string; lastSeenAt: string; expiresAt: string; ip: string | null; revokedAt: string | null }>;
  revoke(sessionId: string): void; revokeAll(exceptSessionId?: string): number;
  totpSetup(): Promise<{ secret: string; otpauthUrl: string; recoveryCodes: string[] }>;
  totpEnable(code: string): Promise<void>; totpDisable(): Promise<void>; totpEnabled(): boolean;
  changePassword(current: string, next: string): Promise<void>;
  /** Check the operator's password without creating a session (re-auth before TOTP changes). */
  verifyPassword(password: string): Promise<boolean>;
}

// ---------- briefing / conductor ----------
export interface BriefingService { snapshot(): S.Briefing }

// ---------- changelog ----------
/** What a page of the changelog is asked for. `before` is the cursor a previous page returned. */
export interface ChangelogQuery { projectId?: string | null; before?: string | null; limit?: number }
/** A range of days to aggregate, in the timezone the caller names. `from`/`to` are `YYYY-MM-DD`. */
export interface ChangelogHeatmapQuery { projectId?: string | null; from?: string | null; to?: string | null; timezone?: string | null }
/**
 * The human-facing record of what happened (PLAN §13.6): a read-only projection over the `activity`
 * table. There is deliberately no write, edit or delete member — the record is append-only, and the
 * only thing that appends to it is `recordActivity` on the path that caused the event.
 */
export interface ChangelogService {
  list(q?: ChangelogQuery): S.ChangelogPage;
  heatmap(q?: ChangelogHeatmapQuery): S.ChangelogHeatmap;
}

// ---------- pull requests ----------
/**
 * Why a project's pull requests cannot be listed (VS-97). Every one of these is a settled statement
 * about the project rather than a failure, which is why the list answers with one instead of an
 * error status: a section cannot tell "this project has no forge" from "the request failed" out of
 * an HTTP code, and it must not show an error for the first.
 */
export type PullRequestUnavailable = 'no_forge' | 'not_authenticated' | 'no_clone' | 'unsupported' | 'unreachable' | 'no_local_branch';
/** The ticket a pull request belongs to, as a list entry shows it. */
export interface PullRequestTicket { id: string; identifier: string; title: string; status: S.TicketStatus; hasPlan: boolean }
/** One listed pull request with everything the daemon could join to it. */
export interface ProjectPullRequest extends ForgePullRequest {
  ticket: PullRequestTicket | null;
  /** The OpenSpec change its ticket implements, or null — including when it has no ticket. */
  changeName: string | null;
  queue: { state: 'landing' | 'waiting'; position: number | null } | null;
}
export interface ProjectPullRequestDetail extends ProjectPullRequest { body: string; files: ForgeChangedFile[]; checkRuns: ForgeCheck[]; /** The pull request's current head commit (VS-452), or null when the forge reports none. */ headSha: string | null }
export interface ProjectPullRequests {
  projectId: string;
  available: boolean;
  reason: PullRequestUnavailable | null;
  /** Only ever set for `unreachable`: what the forge said. */
  message: string | null;
  /** The forge could not be re-read and this is the previous answer, still being served. */
  stale: boolean;
  capturedAt: string;
  windowDays: number;
  open: ProjectPullRequest[];
  recent: ProjectPullRequest[];
}
export interface PullRequestDetailResult {
  projectId: string; available: boolean; reason: PullRequestUnavailable | null; message: string | null; stale: boolean;
  /** Null with `available: true` means the forge has no such pull request. */
  pullRequest: ProjectPullRequestDetail | null;
}
/** One changed file's identity and shape, from the diff itself rather than the forge's own file list (VS-107). */
export interface DiffFileSummary {
  path: string; previousPath: string | null; status: DiffFileStatus;
  additions: number; deletions: number; binary: boolean; tooLarge: boolean;
}
export interface PullRequestDiffFilesResult {
  projectId: string; number: number; available: boolean; reason: PullRequestUnavailable | null; message: string | null; stale: boolean;
  files: DiffFileSummary[];
}
export interface DiffFileContent extends DiffFileSummary { hunks: DiffHunk[] }
export interface PullRequestDiffFileResult {
  projectId: string; number: number; available: boolean; reason: PullRequestUnavailable | null; message: string | null;
  /** `available: true` with `file: null` means the diff has no such path. */
  file: DiffFileContent | null;
}
export interface PullRequestDiffContextResult {
  projectId: string; number: number; available: boolean; reason: PullRequestUnavailable | null;
  /** Base-revision content for the requested range; empty when the file has none there (an added file, or past its end). */
  lines: string[];
}

/** Read-only (VS-97, diff content VS-107): there is no member here that writes, to the forge or to the database. */
export interface PullRequestsService {
  list(projectId: string): Promise<ProjectPullRequests>;
  get(projectId: string, number: number): Promise<PullRequestDetailResult>;
  /** The changed-file manifest for a pull request's diff — cheap: never carries a hunk. */
  diffFiles(projectId: string, number: number): Promise<PullRequestDiffFilesResult>;
  /** One file's hunks, sliced from the same diff `diffFiles` already read and cached. */
  diffFile(projectId: string, number: number, path: string): Promise<PullRequestDiffFileResult>;
  /** Base-revision content for a collapsed region's expand control. */
  diffContext(projectId: string, number: number, path: string, startLine: number, endLine: number): Promise<PullRequestDiffContextResult>;
}

// ---------- secrets ----------
/**
 * Registering a value the human supplied, and reading one back for the daemon alone (VS-92). The
 * value is never in the database and never on any client, channel or agent surface: `list` says
 * only whether one is held, and `value` has exactly one caller, `roleSecretsEnv`.
 */
export interface SecretsService {
  put(actor: Actor, input: { name: string; envVarName?: string; scope?: S.SecretScope; scopeId?: string | null }, value: string): S.WorkspaceSecret;
  list(): S.WorkspaceSecret[];
  /** Workspace-local registration and encrypted presence only. */
  metadata(name: string): S.WorkspaceSecret | null;
  /** Is this name registered at all — what `roles.setSecrets` checks before accepting a list. */
  has(name: string): boolean;
  /** Daemon-only. Do not expose through a route, a tool or an event. */
  value(name: string): string | null;
  /** Removes the registration and the stored value. A name that was never registered is a no-op. */
  clear(actor: Actor, name: string): void;
}

/** One finished ticket waiting on, or included in, a promotion (VS-568). */
export interface PromotionTicket { id: string; identifier: string; title: string }
/** VS-584: how a promotion reaches the default branch. */
export type PromotionStrategy = 'pull-request' | 'direct-push';
/** VS-584: the lifecycle of a promotion record. `open` is a raised card; `pending` is a pull request awaiting checks. */
export type PromotionState = 'open' | 'pending' | 'held' | 'merged';
/** VS-584: the promotion in flight (or last run) for a project, carried on the decision and read back by the surface. */
export interface PromotionRecord {
  state: PromotionState;
  strategy: PromotionStrategy;
  prUrl: string | null;
  mergeMethod: string | null;
  landingHead: string | null;
  defaultHead: string | null;
  heldReason: string | null;
  /** When a pending pull request first waited, so the no-CI grace is bounded. */
  pendingSince?: string | null;
  /** VS-632: the card's snapshot of the branches, content and waiting tickets at `landingHead`. */
  landing?: string;
  defaultBranch?: string;
  changedFiles?: number;
  additions?: number;
  deletions?: number;
  ahead?: number;
  behind?: number;
  tickets?: PromotionTicket[];
  notes?: string[];
  /**
   * VS-632: true when the weaver's review was made at a head the landing branch has since moved past,
   * so Approve is held until the weaver marks the card at the current head. Recomputed on every
   * refresh so it clears itself once a review lands; absent reads as not stale.
   */
  reviewStale?: boolean;
  updatedAt: string;
}
export interface PromotionStatus {
  /** False when the project's landing branch is its default branch: there is nothing to promote. */
  applicable: boolean;
  landing: string; defaultBranch: string; landingHead: string | null; defaultHead: string | null;
  /** Commits landing holds that the default branch lacks, and the reverse (a hotfix landed directly). */
  ahead: number; behind: number;
  commits: Array<{ sha: string; subject: string }>; behindCommits: Array<{ sha: string; subject: string }>;
  tickets: PromotionTicket[];
  /** VS-584: the content being promoted — the tree diff `default...landing`. Empty when already shipped. */
  changedFiles: number; additions: number; deletions: number;
  /** VS-584: how this promotion will run, resolved from the project's policy and the forge. */
  strategy: PromotionStrategy;
  /** Ahead, not behind: a fast-forward is possible. For a pull request, `behind` does not block. */
  canPromote: boolean;
  /** Why the card cannot offer Promote, naming the conflict; null when it can. */
  heldReason: string | null;
  notes: string[];
  /** VS-584: the in-flight or last promotion, for the project's promotion surface. */
  promotion: PromotionRecord | null;
}
/** Land-then-promote's second half (VS-568, VS-584): the only path that lands a project's default branch. */
export interface PromotionService {
  status(projectId: string): Promise<PromotionStatus>;
  /** Raise the project's `promotion_approval` for the human; supersedes an earlier open one. */
  request(actor: Actor, projectId: string): Promise<S.Decision>;
  /** The landing head a promotion card is about to promote, for the weaver's review mark. */
  currentHead(d: S.Decision): Promise<string | null>;
  /**
   * Promote the reviewed landing head. A direct push or a merge whose checks are already green completes
   * here; a pull request whose checks are still running returns `pending` and is finished by `advance`.
   * Throws, leaving the card open, on any refusal.
   */
  execute(actor: Actor, d: S.Decision): Promise<{ promotedHead: string | null; prUrl?: string; pending?: boolean }>;
  /** VS-584: complete in-flight promotions whose checks have resolved; called on the supervisor's cadence. */
  advance(): Promise<number>;
  /**
   * VS-632: recompute every open promotion card whose landing head has moved — its context, options
   * and target — and wake the weaver to review the new head. Called on the supervisor's cadence.
   */
  refresh(): Promise<number>;
}

export interface CoreServices {
  promotion: PromotionService;
  tickets: TicketsService; decisions: DecisionsService; projects: ProjectsService; roles: RolesService; workers: WorkersService;
  wake: WakeService; runs: RunsService; dispatcher: Dispatcher; supervisor: Supervisor; knowledge: KnowledgeService; specs: SpecsService;
  openspec: OpenSpecService; usage: UsageService; knowledgeUsage: KnowledgeUsageService; accounts: AccountsService; threads: ThreadsService; briefing: BriefingService; jobs: JobsService;
  changelog: ChangelogService; models: ModelsService; secrets: SecretsService; pullRequests: PullRequestsService;
  routines: RoutinesService; weaverArtifacts: WeaverArtifactsService;
  /** VS-622: a plan-scoped artifact store beside `weaverArtifacts`, for a planning agent's own plan. */
  planArtifacts: PlanArtifactsService;
  /** VS-397: a project's roadmap of future ideas — list, create, update (reorder/status/ticket) and delete. */
  roadmap: RoadmapService;
  /** VS-328: the live per-worker activity line and last test tally the board reads and streams. */
  activity: WorkerActivityService;
  /** VS-398: a captain-authored, pre-ticket draft plan and its ordered draft tickets. */
  planning: PlanningService;
  /**
   * VS-579: the daemon-level incident service, when the process provides one (the server does; a
   * bare core test may not). Used for incidents the daemon files itself, such as a repeated worker
   * memory kill — never for an agent's own `weave_incident`.
   */
  incidents?: IncidentsService;
}

export interface PlanDraftInput {
  title: string;
  /** VS-622: an optional short summary shown on the collapsed card; over `PLAN_DRAFT_SUMMARY_MAX` is refused. */
  summary?: string | null;
  description?: string;
  kind: S.PlanDraftKind;
  priority?: S.TicketPriority;
  targetRoleId?: string | null;
  suggestedTier: S.PlanDraftTier;
  tierOverride?: S.PlanDraftTier | null;
  /** Other draft ids in the same plan this draft is blocked by. */
  blockedBy?: string[];
}

export interface PlanDraftPatch {
  title?: string;
  /** VS-622: set the short summary; null or blank clears it back to the description fallback. */
  summary?: string | null;
  description?: string;
  kind?: S.PlanDraftKind;
  priority?: S.TicketPriority;
  targetRoleId?: string | null;
  suggestedTier?: S.PlanDraftTier;
  tierOverride?: S.PlanDraftTier | null;
  blockedBy?: string[];
  position?: number;
}

/**
 * A captain-authored, pre-ticket draft plan (VS-398): one `drafting` plan per project, an ordered list
 * of draft tickets, submitted to the weaver as one structured handoff. This service owns the plan and
 * draft *data* only — spawning the planning agent and creating the plan's chat thread are a separate
 * concern (`WorkersService`), so `create` takes an already-created `threadId` rather than making one.
 */
export interface PlanningService {
  /** The project's plan history, most recent first. */
  list(projectId: string): S.Plan[];
  get(planId: string): S.Plan;
  /** The project's most recently created `drafting` plan, or null if none is in progress (VS-477). */
  getDrafting(projectId: string): S.Plan | null;
  /** VS-477: the project's `drafting` plans as tab summaries (title, status, draft count), newest first. */
  listDrafting(projectId: string): S.PlanSummary[];
  create(actor: Actor, projectId: string, input: { threadId: string; title?: string | null }): S.Plan;
  /**
   * VS-477: set a plan's tab title. `source: 'auto'` is the planner naming its own plan and is
   * refused once captain has renamed it; `source: 'human'` is captain's own rename and always wins.
   */
  setTitle(actor: Actor, planId: string, title: string, source: S.PlanTitleSource): S.Plan;
  /** Sets or clears the plan's live planning agent (VS-398 storage: `plans.agent_id`). */
  setAgent(planId: string, agentId: string | null): S.Plan;
  discard(actor: Actor, planId: string): S.Plan;
  /** Marks `submitted`; freezes further draft edits. Does not itself notify the weaver — the caller enqueues the `plan_submitted` wake. */
  submit(actor: Actor, planId: string): S.Plan;

  listDrafts(planId: string): S.PlanDraft[];
  getDraft(draftId: string): S.PlanDraft;
  /** Other draft ids (in the same plan) this draft is blocked by. */
  draftBlockers(draftId: string): string[];
  /**
   * The plan's draft ids in an order where every draft's dependencies come before it — a
   * topological sort over `plan_draft_blockers`, tied by `position` so drafts with no ordering
   * constraint between them keep captain's own order. Creating tickets in this order lets the weaver
   * pass each dependency's already-created ticket id as `blockedBy` without a second pass.
   */
  creationOrder(planId: string): string[];
  addDraft(actor: Actor, planId: string, input: PlanDraftInput): S.PlanDraft;
  updateDraft(actor: Actor, draftId: string, patch: PlanDraftPatch): S.PlanDraft;
  removeDraft(actor: Actor, draftId: string): void;
  /** Records what submission did with a draft: linked to the ticket the weaver created, or failed with a reason. Weaver-only in practice. */
  linkDraft(draftId: string, outcome: { ticketId: string } | { failureReason: string }): S.PlanDraft;
  /**
   * VS-517: the draft (and its plan) a ticket was created from, whether linked by post-submission
   * weaver processing or by the planner dispatching a scout draft directly — null for a ticket with
   * no such draft. Used to route a dispatched scout's completion back to its plan's planner.
   */
  findDraftByTicket(ticketId: string): { draftId: string; planId: string } | null;
  /**
   * VS-550: the plan a ticket was created from, read back through `plan_drafts.created_ticket_id`,
   * or null for a ticket with no such draft. `dispatched` distinguishes a draft that became the
   * ticket while its plan was still `drafting` from one linked at submission.
   */
  planOriginForTicket(ticketId: string): S.PlanOrigin | null;
  /** VS-550: every ticket in this workspace with a plan origin, for the work page's board. */
  listPlanOrigins(): S.PlanOrigin[];
  /**
   * VS-517: dispatch a `scout` draft in the caller's own `drafting` plan as a real ticket immediately,
   * without waiting for plan submission. Refused for any other draft kind, a draft not in `pending`
   * status, or a plan that is not `drafting`. Links the draft to the created ticket the same way
   * post-submission processing does (`linkDraft`), so it is never re-filed at submission time.
   */
  dispatchDraft(actor: Actor, draftId: string): S.PlanDraft;
}

export interface RoadmapCreateInput {
  title: string;
  notes?: string;
  status?: S.RoadmapStatus;
  ticketId?: string | null;
}

export interface RoadmapPatch {
  title?: string;
  notes?: string;
  status?: S.RoadmapStatus;
  position?: number;
  ticketId?: string | null;
}

/** A new roadmap block (VS-478): an ordered, named group of pending tickets. */
export interface RoadmapBlockCreateInput {
  title: string;
  notes?: string;
}

export interface RoadmapBlockPatch {
  title?: string;
  notes?: string;
  status?: S.RoadmapBlockStoredStatus;
  position?: number;
}

/** A new pending ticket inside a block (VS-478): the fields a real ticket needs. */
export interface RoadmapItemCreateInput {
  blockId: string;
  title: string;
  notes?: string;
  description?: string;
  kind?: S.TicketKind;
  priority?: S.TicketPriority;
  roleId?: string | null;
}

/** A pending-ticket write (VS-478): fields plus the move (`blockId`) and the ticket link. */
export interface RoadmapItemPatch {
  title?: string;
  notes?: string;
  description?: string;
  kind?: S.TicketKind;
  priority?: S.TicketPriority;
  roleId?: string | null;
  status?: S.RoadmapStatus;
  position?: number;
  blockId?: string | null;
  ticketId?: string | null;
}

/** What starting a block returned: the block and the one draft the weaver files (VS-478, VS-557). */
export interface RoadmapBlockStart {
  block: S.RoadmapBlock;
  /** One ticket for the whole block by default; null once every item already has a ticket. */
  draft: S.RoadmapBlockDraft | null;
}

/**
 * A project's roadmap (VS-397): durable ideas that are not tickets. Scoped to one project; `get`
 * exists so a route or tool can resolve an item before writing it. VS-478 adds blocks of pending
 * tickets and the bundling merge; VS-557 makes the start return one filing-ready draft for the whole
 * block, because one ticket per block is the default.
 */
export interface RoadmapService {
  list(projectId: string): S.RoadmapItem[];
  get(itemId: string): S.RoadmapItem;
  create(actor: Actor, projectId: string, input: RoadmapCreateInput): S.RoadmapItem;
  update(actor: Actor, itemId: string, patch: RoadmapPatch): S.RoadmapItem;
  remove(actor: Actor, itemId: string): void;
  /** A project's blocks in order, each with its pending tickets in order (VS-478). */
  listBlocks(projectId: string): S.RoadmapBlock[];
  getBlock(blockId: string): S.RoadmapBlock;
  createBlock(actor: Actor, projectId: string, input: RoadmapBlockCreateInput): S.RoadmapBlock;
  updateBlock(actor: Actor, blockId: string, patch: RoadmapBlockPatch): S.RoadmapBlock;
  /** Starts a block and returns one filing-ready draft for its items still without a ticket (VS-557). */
  startBlock(actor: Actor, blockId: string): RoadmapBlockStart;
  /** Adds a pending ticket to a block, appending it to that block's order. */
  addItem(actor: Actor, input: RoadmapItemCreateInput): S.RoadmapItem;
  /** Writes a pending ticket: its fields, its move between blocks, and its created ticket. */
  updateItem(actor: Actor, itemId: string, patch: RoadmapItemPatch): S.RoadmapItem;
  /** Merges two or more pending tickets of one project into the first, recording what it absorbed. */
  mergeItems(actor: Actor, itemIds: string[]): S.RoadmapItem;
  /** The records of what an item absorbed, newest last. */
  merges(itemId: string): S.RoadmapMergeRecord[];
}

export interface RoutineCreateInput {
  name: string;
  trigger: S.RoutineTrigger | Record<string, unknown>;
  instruction: string;
  action?: S.RoutineAction;
  maxTicketsPerFire?: number;
  projectId?: string | null;
}

export interface RoutinePatch {
  name?: string;
  trigger?: S.RoutineTrigger | Record<string, unknown>;
  instruction?: string;
  action?: S.RoutineAction;
  maxTicketsPerFire?: number;
  projectId?: string | null;
  status?: S.RoutineStatus;
}

export interface RoutinesService {
  list(): S.RoutineListItem[];
  get(id: string): S.Routine;
  create(actor: Actor, input: RoutineCreateInput): S.Routine;
  update(actor: Actor, id: string, patch: RoutinePatch): S.Routine;
  remove(actor: Actor, id: string): void;
  usage(id: string, window: S.RoutineUsageWindow, now?: Date): S.RoutineUsage;
  /** Kept fires newest-first, joined to the conductor run (VS-231). Skipped enqueues are absent. */
  fires(id: string): S.RoutineFire[];
  /** Supervisor tick: enqueue a due-now `routine` wake for each active row past `next_fire_at`. */
  fireDue(now?: string): S.Routine[];
  /** After a run ends: clear matching in-flight wakes and snap a still-past `next_fire_at` forward. */
  onRunFinalized(wakes: S.Wakeup[], now?: string): void;
}
